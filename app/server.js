const pg = require("pg");
const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const cookieParser = require("cookie-parser");
const multer = require("multer");
const sharp = require("sharp");
const { Server } = require("socket.io")
const { createServer } = require("http");

const { hashPassword, validatePassword } = require("./passwordUtil");
const {
    startSession,
    updateSession,
    deleteSession,
    clearSessionCookie,
    authMiddleware,
    requireLogin: makeRequireLogin,
    startTokenCleanup
} = require("./sessionUtil");

const app = express();
const port = process.env.PORT || 3000;

const server = createServer(app);
const io = new Server(server);

const LOGIN_PAGE = "/src/login.html";
const IMAGE_DIR = path.join(__dirname, "public", "images");

// Page middleware: redirects to login instead of returning JSON,
// and exposes the session as `user` in every EJS template.
// (API routes use authMiddleware, which returns a JSON 403.)
const requireLogin = makeRequireLogin(LOGIN_PAGE);

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

const env = require("../env.json");
const pool = new pg.Pool(env);

pool.connect()
    .then(function (client) {
        console.log(`Connected to database ${env.database}`);
        client.release();
    })
    .catch(function (err) {
        console.error("Database connection failed:", err.message);
    });

// keep the upload in memory; sharp validates it and writes the final file
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        if (["image/png", "image/jpeg", "image/webp"].includes(file.mimetype)) {
            return cb(null, true);
        }
        cb(new Error("INVALID_TYPE"));
    }
});

function profilePicPath(id) {
    return path.join(IMAGE_DIR, `profile_${id}.png`);
}

// public URL of a profile picture (files are saved by profilePicPath above
// and served by express.static), or null so the page shows an initials circle
function profilePicUrl(id) {
    return id ? `/images/profile_${id}.png` : null;
}

// helper function for uploading images for auction form
function auctionImageUpload(req, res, next) {
    upload.single("productImage")(req, res, (err) => {
        if (!err) return next();

        if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(400).json({
                success: false,
                message: "Product picture must be 2 MB or smaller"
            });
        }

        if (err.message === "INVALID_TYPE") {
            return res.status(400).json({
                success: false,
                message: "Product picture must be a PNG, JPG, or WebP"
            });
        }

        console.error(err);
        return res.status(400).json({
            success: false,
            message: "Could not upload product picture"
        });
    });
}

app.use(express.json());
app.use(cookieParser());
startTokenCleanup();
app.use(express.static(path.join(__dirname, "public")));

// ---------------------------------------------------------------------------
// signup
// ---------------------------------------------------------------------------

// signup (multipart form: text fields + optional profile_pic file)
app.post("/signup", (req, res, next) => {
    upload.single("profile_pic")(req, res, (err) => {
        if (!err) return next();
        if (err.code === "LIMIT_FILE_SIZE") {
            return res.status(400).json({ message: "Profile picture must be 2 MB or smaller" });
        }
        if (err.message === "INVALID_TYPE") {
            return res.status(400).json({ message: "Profile picture must be a PNG, JPG, or WebP" });
        }
        console.error(err);
        return res.status(400).json({ message: "Could not upload profile picture" });
    });
}, async (req, res) => {
    const { username, email, password, confirm_pass } = req.body || {};

    if (typeof username !== "string" || username.length < 1 || username.length > 25) {
        return res.status(400).json({ message: "Please enter valid username" });
    }
    if (typeof email !== "string" || email.length < 1) {
        return res.status(400).json({ message: "Please enter valid email" });
    }
    if (typeof password !== "string" || password.length < 1 ||
        typeof confirm_pass !== "string" || confirm_pass.length < 1) {
        return res.status(400).json({ message: "Password fields cannot be left empty" });
    }
    if (password !== confirm_pass) {
        return res.status(400).json({ message: "Password must match" });
    }

    let picId = null;   // null = blank placeholder image

    try {
        const hashedPassword = await hashPassword(password);

        if (req.file) {
            picId = crypto.randomBytes(16).toString("hex");
            try {
                await sharp(req.file.buffer)
                    .resize(256, 256, { fit: "cover" })
                    .png()
                    .toFile(profilePicPath(picId));
            } catch (imgErr) {
                // sharp rejects files that aren't really images
                picId = null;
                return res.status(400).json({ message: "That file is not a valid image" });
            }
        }

        const inserted = await pool.query(
            `INSERT INTO accounts (username, email, password_hash, profile_pic_id)
             VALUES ($1, $2, $3, $4)
                 RETURNING id`,
            [username, email, hashedPassword, picId]
        );

        // log the new user in right away (replaces any existing session)
        startSession(req, res, inserted.rows[0].id, username, picId);
        return res.status(200).json({ message: "Account Created!" });
    } catch (error) {
        console.error(error);

        // don't leave an orphaned image if the insert failed
        if (picId) fs.unlink(profilePicPath(picId), () => {});

        // 23505 = unique_violation
        if (error.code === "23505") {
            if (error.constraint === "accounts_email_key") {
                return res.status(409).json({ message: "An account already exists with that email" });
            }
            if (error.constraint === "accounts_username_key") {
                return res.status(409).json({ message: "An account already exists with that username" });
            }
            return res.status(409).json({ message: "An account already exists with that email or username" });
        }

        return res.status(500).json({ message: "Could not create account" });
    }
});

// ---------------------------------------------------------------------------
// account
// ---------------------------------------------------------------------------

app.get("/account", requireLogin, async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT username, email, profile_pic_id, bio FROM accounts WHERE id = $1",
            [req.session.accountId]
        );

        if (result.rows.length === 0) {
            // account was deleted while the session was still active
            deleteSession(req.cookies.token);
            clearSessionCookie(res);
            return res.redirect(LOGIN_PAGE);
        }
        const listingsRes = await pool.query(
            `SELECT a.id,
                    a.status,
                    a.starting_price,
                    a.current_highest_bid,
                    i.name,
                    i.image
             FROM auctions a
             JOIN collection_items ci ON ci.id = a.collection_item_id
             JOIN items i ON i.id = ci.item_id
             WHERE a.seller_id = $1
             ORDER BY a.id DESC`,
            [req.session.accountId]
        );

        res.render("account", { active: "account", account: result.rows[0],listings: listingsRes.rows });
    } catch (error) {
        console.error(error);
        res.status(500).send("Could not load your account");
    }
});

app.post("/account/bio", authMiddleware, async (req, res) => {
    const raw = typeof req.body?.bio === "string" ? req.body.bio.trim() : "";
    if (raw.length > 250) {
        return res.status(400).json({ message: "Bio must be 250 characters or less" });
    }

    try {
        await pool.query(
            "UPDATE accounts SET bio = $1 WHERE id = $2",
            [raw || null, req.session.accountId]
        );
        res.json({ ok: true, bio: raw });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Could not save bio" });
    }
});

// ---------------------------------------------------------------------------
// login
// ---------------------------------------------------------------------------

app.post("/login", async (req, res) => {
    const { username, password } = req.body || {};

    if (typeof username !== "string" || username.length < 1 || username.length > 25) {
        return res.status(400).json({ message: "Please enter valid username" });
    }
    if (typeof password !== "string" || password.length < 1) {
        return res.status(400).json({ message: "Please enter password" });
    }

    try {
        const result = await pool.query(
            "SELECT id, username, password_hash, profile_pic_id FROM accounts WHERE username = $1",
            [username]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({ message: "Invalid username or password" });
        }

        const account = result.rows[0];

        let validPassword = false;
        try {
            validPassword = await validatePassword(password, account.password_hash);
        } catch (err) {
            validPassword = false;   // malformed stored hash
        }

        if (!validPassword) {
            return res.status(401).json({ message: "Invalid username or password" });
        }

        // replaces any existing session so old tokens don't pile up
        startSession(req, res, account.id, account.username, account.profile_pic_id);
        return res.status(200).json({ message: "Login successful", username: account.username });
    } catch (error) {
        console.error("Login database error:", error);
        return res.status(500).json({ message: "Something went wrong" });
    }
});

// ---------------------------------------------------------------------------
// reset-password
// ---------------------------------------------------------------------------

// NOTE: still unauthenticated. Anyone who knows an email can change that
// account's password. Add an emailed token or require login before launch.
app.post("/reset-password", async (req, res) => {
    const { email, password, confirm_pass } = req.body || {};

    if (typeof email !== "string" || email.length < 1) {
        return res.status(400).json({ message: "Please enter valid email" });
    }
    if (typeof password !== "string" || password.length < 1) {
        return res.status(400).json({ message: "Please enter a new password" });
    }
    if (password !== confirm_pass) {
        return res.status(400).json({ message: "Passwords must match" });
    }

    try {
        const hashedPassword = await hashPassword(password);

        const result = await pool.query(
            "UPDATE accounts SET password_hash = $1 WHERE email = $2",
            [hashedPassword, email]
        );

        if (result.rowCount === 0) {
            return res.status(404).json({ message: "No account found with that email" });
        }

        return res.status(200).json({ message: "Password updated!" });
    } catch (error) {
        console.error(error);
        return res.status(500).json({ message: "Could not reset password" });
    }
});

// ---------------------------------------------------------------------------
// logout
// ---------------------------------------------------------------------------

app.post("/logout", (req, res) => {
    deleteSession(req.cookies && req.cookies.token);
    clearSessionCookie(res);
    res.redirect(LOGIN_PAGE);
});

// ---------------------------------------------------------------------------
// sessions
// ---------------------------------------------------------------------------

// current user info for client-side scripts
app.get("/api/session", authMiddleware, (req, res) => {
    res.json({
        username: req.session.username,
        profilePicId: req.session.profilePicId
    });
});

// ---------------------------------------------------------------------------
// items
// ---------------------------------------------------------------------------

app.get("/items", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, name, brand, series, image, rarity
             FROM items
             ORDER BY brand, series, name`
        );
        res.status(200).json(result.rows);
    } catch (error) {
        console.error("Error fetching items:", error);
        res.status(500).json({ message: "Could not retrieve collectibles" });
    }
});

// ---------------------------------------------------------------------------
// item view
// ---------------------------------------------------------------------------
app.get("/itemView/:itemID", requireLogin, async (req, res) => {
    const itemID = req.params.itemID;

    try {
        // Retrieve item information
        const itemResult = await pool.query(
            `SELECT
                id,
                name,
                brand,
                series,
                quality,
                image,
                rarity
             FROM items
             WHERE id = $1`,
            [itemID]
        );

        if (itemResult.rows.length === 0) {
            return res.status(404).send("Item not found");
        }

        // Retrieve the most relevant auction for this item
        const auctionResult = await pool.query(
            `SELECT
                a.id AS auction_id,
                a.status,
                a.starting_price,
                a.current_highest_bid,
                a.end_time
             FROM auctions a
             JOIN collection_items ci
                ON a.collection_item_id = ci.id
             WHERE ci.item_id = $1
             ORDER BY
                (a.status = 'open') DESC,
                a.start_time DESC
             LIMIT 1`,
            [itemID]
        );

        const favoriteResult = await pool.query(
            `SELECT 1 FROM favorites WHERE account_id = $1 AND item_id = $2`,
            [req.session.accountId, itemID]
        );

        const item = itemResult.rows[0];
        const auctionRow = auctionResult.rows[0];

        // Format auction information if an auction exists
        const auction = auctionRow ? {
            id: auctionRow.auction_id,
            status: auctionRow.status,
            starting_price: auctionRow.starting_price,
            current_highest_bid: auctionRow.current_highest_bid,
            end_time: auctionRow.end_time
        } : null;

        res.render("item-view", {
            active: "itemView",
            item: item,
            auction: auction,
            isFavorite: favoriteResult.rows.length > 0
        });

    } catch (error) {
        console.error(error);
        res.status(500).send("Internal server error");
    }
});

app.post("/itemView/:itemID", requireLogin, async (req, res) => {
    try {
        console.log("POST itemView route reached");
        console.log("Item ID:", req.params.itemID);
        const itemID = Number(req.params.itemID);
        const accountID = req.session.accountId;

        // Validate item ID
        if (!Number.isSafeInteger(itemID) || itemID <= 0) {
            return res.status(400).json({
                success: false,
                message: "Invalid item ID"
            });
        }

        // Check that item exists
        const itemCheck = await pool.query(
            "SELECT id FROM items WHERE id = $1",
            [itemID]
        );

        if (itemCheck.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: "Item not found"
            });
        }

        // Add item to user's collection
        const result = await pool.query(
            `INSERT INTO collection_items (account_id, item_id)
             VALUES ($1, $2)
             RETURNING id`,
            [accountID, itemID]
        );

        console.log("Item check:", itemCheck.rows);
        console.log("Account ID:", accountID);
        console.log("Insert result:", result.rows);

        res.status(201).json({
            success: true,
            message: "Item added to collection",
            collectionItemID: result.rows[0].id
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: "Failed to add item to collection"
        });
    }
});


// ---------------------------------------------------------------------------
// auction
// ---------------------------------------------------------------------------

// submit auction form
app.post("/auctionForm/:itemID", authMiddleware, auctionImageUpload, async (req, res) => {
    let savedImagePath = null;

    try {
        const itemID = Number(req.params.itemID);
        const accountID = req.session.accountId;

        // validate item ID
        if (!Number.isSafeInteger(itemID) || itemID <= 0) {
            return res.status(400).json({
                success: false,
                message: "Invalid item ID"
            });
        }

        // validate starting price
        const startingPrice = Number(req.body.startingPrice);

        if (req.body.startingPrice === "" || !Number.isFinite(startingPrice) || startingPrice < 0) {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid starting price"
            });
        }

        // validate auction deadline
        const endTime = new Date(req.body.auctionDeadline);

        if (Number.isNaN(endTime.getTime()) || endTime <= new Date()) {
            return res.status(400).json({
                success: false,
                message: "Auction deadline must be in the future"
            });
        }

        // validate description
        const description = String(req.body.description || "").trim();

        if (description.length > 2000) {
            return res.status(400).json({
                success: false,
                message: "Description must be 2000 characters or fewer"
            });
        }

        // get one of the user's available copies of this item
        const checkItem = await pool.query(
            `SELECT ci.id
             FROM collection_items ci
             WHERE ci.item_id = $1
               AND ci.account_id = $2
               AND NOT EXISTS (
                   SELECT 1
                   FROM auctions a
                   WHERE a.collection_item_id = ci.id
                     AND a.status = 'open'
               )
             ORDER BY ci.id
             LIMIT 1`,
            [itemID, accountID]
        );

        if (checkItem.rows.length === 0) {
            return res.status(400).json({
                success: false,
                message: "You do not own an available copy of this item"
            });
        }

        // id of the specific copy, not the catalog item id
        const collectionItemID = checkItem.rows[0].id;

        // save optional uploaded image
        if (req.file) {
            const filename = `auction_${crypto.randomBytes(16).toString("hex")}.webp`;

            await fs.promises.mkdir(IMAGE_DIR, { recursive: true });

            const outputPath = path.join(IMAGE_DIR, filename);

            await sharp(req.file.buffer)
                .rotate()
                .resize(1200, 1200, {
                    fit: "inside",
                    withoutEnlargement: true
                })
                .webp()
                .toFile(outputPath);

            savedImagePath = outputPath;
        }

        const imageURL = savedImagePath
            ? `/images/${path.basename(savedImagePath)}`
            : null;

        // add to auctions table
        const result = await pool.query(
            `INSERT INTO auctions
                (collection_item_id, seller_id, starting_price,
                 end_time, description, image_path)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id`,
            [
                collectionItemID,
                accountID,
                startingPrice,
                endTime,
                description,
                imageURL
            ]
        );

        // give frontend the new auction ID
        return res.status(201).json({
            success: true,
            message: "Auction created successfully",
            auctionID: result.rows[0].id
        });

    } catch (error) {
        // remove uploaded image if the database insert failed
        if (savedImagePath) {
            await fs.promises.unlink(savedImagePath).catch(() => {});
        }

        console.error("Error submitting Auction Form:", error);

        if (error.code === "23505") {
            return res.status(409).json({
                success: false,
                message: "This copy already has an active auction"
            });
        }

        return res.status(500).json({
            success: false,
            message: "Could not put item up for auction"
        });
    }
});


// place a bid (placeholder: bidder comes from the session, never from the body)
app.post("/auctionItemView/:auctionID", authMiddleware, async (req, res) => {
    try {
        const bidAmount = Number(req.body?.bidAmount);
        const auctionId = req.params.auctionID;
        const bidderId = req.session.accountId;
        

        const auctionInfo = await pool.query(
            `SELECT current_highest_bid, seller_id FROM auctions WHERE id = $1`,
            [auctionId]
        );

        if (auctionInfo.rows.length === 0) {
            return res.status(404).json({ success: false, message: "404: Auction not found" });
        }

        console.log(`Bid from account ${bidderId}:`, bidAmount);

        // validate bid
        if (Number(bidderId) === Number(auctionInfo.rows[0].seller_id)) {
            return res.status(400).json({ success: false, message: "Cannot bid on your own auction listing" });
        }

        const currBid = Number(auctionInfo.rows[0].current_highest_bid)

        if (!Number.isFinite(bidAmount) || bidAmount < 0.01 || bidAmount < currBid + 0.50) {
            return res.status(400).json({ success: false, message: "Invalid bid amount" });
        }

        // TOOD: update db with new bid
        const updatedPrice = await pool.query (
            `UPDATE auctions 
            SET current_highest_bid = $1, 
                current_highest_bidder_id = $2
            WHERE id= $3 
                AND current_highest_bid + 0.50 <= $1
                AND status = 'open'
                AND end_time > NOW()
            RETURNING current_highest_bid`,
            [bidAmount, bidderId, auctionId]
        );

        // check row count before updating page
        if (updatedPrice.rowCount === 0) {
            return res.status(409).json({ success: false, message: "Bid not accepted. The auction may have ended or someone placed a higher bid" })
        }

        // after successful db update:
        io.to(String(auctionId)).emit("newBid", {
            newPrice: updatedPrice.rows[0].current_highest_bid
        })

        res.status(200).json({ success: true, message: "Bid placed successfully" });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: "Failed to place bid." });
    }
});

// connect to live auction
app.get("/auctionItemView/:auctionID", requireLogin, async (req, res) => {
    const auctionID = req.params.auctionID;

    try {
        const results = await pool.query(
          `SELECT
                a.id AS auction_id,
                a.starting_price,
                a.current_highest_bid,
                a.current_highest_bidder_id,
                a.description,
                a.image_path,
                a.end_time,
                a.status,

                ci.item_id,

                i.name AS item_name,
                i.brand AS item_brand,
                i.series AS item_series,
                i.quality AS item_quality,
                i.image AS item_image,
                i.rarity AS item_rarity,

                ac.username AS seller_username

            FROM auctions a
            JOIN collection_items ci ON a.collection_item_id = ci.id
            JOIN items i ON ci.item_id = i.id
            JOIN accounts ac ON a.seller_id = ac.id
            WHERE a.id = $1;`,
          [auctionID]  
        );

        // validate auction's existence
        if (results.rows.length === 0) {
            return res.status(404).json({ success: false, message: "404: Auction not found" });
        }

        const row = results.rows[0]; 

        const auctionDetails = {
            id: row.auction_id,
            seller_username: row.seller_username,
            starting_price: row.starting_price,
            current_highest_bid: row.current_highest_bid,
            current_highest_bidder_id: row.current_highest_bidder_id,
            end_time: row.end_time,
            status: row.status
        };

        const itemDetails = {
            id: row.item_id,
            name: row.item_name,
            brand: row.item_brand,
            series: row.item_series,
            quality: row.item_quality,
            image: row.image_path ? row.image_path : row.item_image,
            description: row.description,
            rarity: row.item_rarity,
        }

        // check if auction has ended but hasn't been finalized yet
        if (
            auctionDetails.status === "open" &&
            new Date(auctionDetails.end_time) <= new Date()
        ) {
            await finalizeAuction(auctionDetails.id);

            // get the updated status
            const updatedAuction = await pool.query(
                `SELECT status
                FROM auctions
                WHERE id = $1`,
                [auctionDetails.id]
            );

            auctionDetails.status = updatedAuction.rows[0].status;
        }

        res.render("auction-view", {
            active: "auctionItemView",
            auctionID: auctionDetails.id,
            auction: auctionDetails,
            itemDetails: itemDetails
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, message: "Internal server error" });
    }
    
})

// transfer item to/from collections after auction ends
async function finalizeAuction(auctionID) {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        // lock auction (two processes can't finalize simultaneously)
        const result = await client.query(
            `SELECT
                id,
                collection_item_id,
                seller_id,
                current_highest_bidder_id,
                (end_time <= NOW()) AS has_ended,
                status
             FROM auctions
             WHERE id = $1
             FOR UPDATE`,
            [auctionID]
        );

        if (result.rows.length === 0) {
            await client.query("ROLLBACK");
            return { status: "not_found" };
        }

        const auction = result.rows[0];

        // verify if auction is already closed
        if (auction.status !== "open") {
            await client.query("ROLLBACK");
            return { status: "already_finalized" };
        }
        if (!auction.has_ended) {
            await client.query("ROLLBACK");
            return { status: "not_ended" };
        }

        // if no bids, close auction
        if (auction.current_highest_bidder_id === null) {
            await client.query (
                `UPDATE auctions
                 SET status = 'expired'
                 WHERE id = $1`,
                [auctionID]
            );
            await client.query("COMMIT");

            return { status: "expired" };
        }

        // transfer to item to winner's collection, remove from seller's collection
        const transfer = await client.query(
            `UPDATE collection_items
             SET account_id = $1
             WHERE id = $2
               AND account_id = $3
             RETURNING id`,
            [
                auction.current_highest_bidder_id,
                auction.collection_item_id,
                auction.seller_id
            ]
        );

        // validate item was in seller's collection
        if (transfer.rowCount === 0) {
            throw new Error("Failed to transfer item to auction winnder");
        }

        // mark auction as sold
        await client.query(
            `UPDATE auctions
             SET status = 'sold'
             WHERE id = $1`,
            [auctionID]
        );

        await client.query("COMMIT");

        return {
            status: "sold",
            winnerId: auction.current_highest_bidder_id
        };
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Error finalizing auction: ", error);
        throw error;
    } finally {
        client.release();
    }
}

// check if auction ended
async function verifyAuctionEnded() {
    try {
        const result = await pool.query(
             `SELECT id
             FROM auctions
             WHERE status = 'open'
               AND end_time <= NOW()`
        );

        for (const auction of result.rows) {
            const auctionResult = await finalizeAuction(auction.id);

            // notify auction room
            if (auctionResult.status === "sold" || auctionResult.status === "expired") {
                io.to(String(auction.id)).emit("auctionEnded", auctionResult);
            }
        }
    } catch (error) {
        console.error("Error verifying if auction ended: ", error);
    }
}

// ---------------------------------------------------------------------------
// WebSockets (Live Auction)
// ---------------------------------------------------------------------------
io.on("connection", (socket) => {
    console.log("socket.id", socket.id);

    socket.on("joinAuction", async (data) => {
        try {    const auctionID = Number(data?.auctionID);

            // validate auction existence
            if (!Number.isSafeInteger(auctionID) || auctionID <= 0) {
                return;
            }

            const result = await pool.query(
                "SELECT id FROM auctions WHERE id = $1",
                [auctionID]
            );

            if (result.rows.length === 0) {
                return;
            }

            socket.join(String(auctionID));
        } catch (error) {
            console.error("Could not join auction:", error);
        }

    });
});

// ---------------------------------------------------------------------------
 // listings
 // ---------------------------------------------------------------------------
app.get("/listings", requireLogin, (req, res) => {
    res.render("listings", {
        active: "listings"
    });
});

 app.get("/api/listings", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT
                i.id AS item_id,
                i.name,
                i.brand,
                i.series,
                i.image,
                i.quality,
                i.rarity,
                a.auction_id,
                a.starting_price,
                a.current_highest_bid,
                a.auction_status,
                a.end_time,
                CASE
                    WHEN a.auction_id IS NOT NULL THEN TRUE
                    ELSE FALSE
                END AS is_auction
            FROM items i
            LEFT JOIN LATERAL (
                SELECT
                    au.id AS auction_id,
                    au.starting_price,
                    au.current_highest_bid,
                    au.status AS auction_status,
                    au.end_time
                FROM collection_items ci
                JOIN auctions au
                    ON au.collection_item_id = ci.id
                WHERE ci.item_id = i.id
                    AND au.status = 'open'
                    AND au.start_time <= NOW()
                    AND au.end_time > NOW()
                ORDER BY au.end_time ASC, au.id ASC
                LIMIT 1
            ) a ON TRUE
            ORDER BY i.brand, i.name
        `);

        res.json(result.rows);

    } catch (error) {
        console.error("Error fetching listings:", error);

        res.status(500).json({
            message: "Could not load listings"
        });
    }
});
// ---------------------------------------------------------------------------
// collections (home page)
// ---------------------------------------------------------------------------

// collections page: your own, or an accepted friend's
app.get("/collections/:username", requireLogin, async (req, res) => {
    const me = req.session.username;
    const target = req.params.username;

    if (target.toLowerCase() === me.toLowerCase()) {
        return res.render("collections", { active: "collections", owner: me, isOwner: true });
    }

    try {
        const result = await pool.query(
            `SELECT a.username
             FROM accounts a
                      JOIN friendships f
                           ON (f.requester_id = $1 AND f.addressee_id = a.id)
                               OR (f.addressee_id = $1 AND f.requester_id = a.id)
             WHERE LOWER(a.username) = LOWER($2)
               AND f.status = 'accepted'`,
            [req.session.accountId, target]
        );

        // not a friend (or no such user): send them back to their own page
        if (result.rows.length === 0) {
            return res.redirect(`/collections/${encodeURIComponent(me)}`);
        }

        res.render("collections", {
            active: "collections",
            owner: result.rows[0].username,
            isOwner: false
        });
    } catch (err) {
        console.error(err);
        res.status(500).send("Could not load collection");
    }
});

app.get("/api/collections/:username", authMiddleware, async (req, res) => {
    const myId = req.session.accountId;
    const target = req.params.username;

    try {
        const owner = await pool.query(
            `SELECT a.id
             FROM accounts a
             WHERE LOWER(a.username) = LOWER($2)
               AND (a.id = $1
                 OR EXISTS (
                     SELECT 1 FROM friendships f
                     WHERE f.status = 'accepted'
                       AND ((f.requester_id = $1 AND f.addressee_id = a.id)
                         OR (f.addressee_id = $1 AND f.requester_id = a.id))
                 ))`,
            [myId, target]
        );

        if (owner.rows.length === 0) {
            return res.status(404).json({ message: "Collection not found" });
        }

        const result = await pool.query(
            `SELECT i.id, i.name, i.brand, i.series, i.image, i.rarity,
                    COUNT(*)::int AS quantity
             FROM collection_items ci
                      JOIN items i ON i.id = ci.item_id
             WHERE ci.account_id = $1
             GROUP BY i.id
             ORDER BY i.brand, i.series, i.name`,
            [owner.rows[0].id]
        );

        res.json({ items: result.rows });
    } 
    catch (err) {
        console.error(err);
        res.status(500).json({ message: "Could not load collection" });
    }
});

const LIST_TABLES = { favorites: "favorites", wishlist: "wishlist_items" };

app.get("/api/:list(favorites|wishlist)", authMiddleware, async (req, res) => {
    const table = LIST_TABLES[req.params.list];

    try {
        const result = await pool.query(
            `SELECT i.id, i.name, i.brand, i.series, i.image, i.rarity
             FROM ${table} l
                      JOIN items i ON i.id = l.item_id
             WHERE l.account_id = $1
             ORDER BY l.created_at DESC`,
            [req.session.accountId]
        );
        res.json({ items: result.rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Could not load list" });
    }
});

app.post("/api/:list(favorites|wishlist)", authMiddleware, async (req, res) => {
    const table = LIST_TABLES[req.params.list];
    const itemID = Number.parseInt(req.body && req.body.itemID, 10);

    if (!Number.isInteger(itemID)) {
        return res.status(400).json({ ok: false, message: "Invalid item" });
    }

    try {
        await pool.query(
            `INSERT INTO ${table} (account_id, item_id)
             VALUES ($1, $2)
             ON CONFLICT (account_id, item_id) DO NOTHING`,
            [req.session.accountId, itemID]
        );
        res.json({ ok: true });
    } catch (err) {
        if (err.code === "23503") {
            return res.status(404).json({ ok: false, message: "Item not found" });
        }
        console.error(err);
        res.status(500).json({ ok: false, message: "Could not add item" });
    }
});

app.delete("/api/:list(favorites|wishlist)/:itemId", authMiddleware, async (req, res) => {
    const table = LIST_TABLES[req.params.list];
    const itemID = Number.parseInt(req.params.itemId, 10);

    if (!Number.isInteger(itemID)) {
        return res.status(400).json({ ok: false, message: "Invalid item" });
    }

    try {
        const result = await pool.query(
            `DELETE FROM ${table} WHERE account_id = $1 AND item_id = $2`,
            [req.session.accountId, itemID]
        );
        res.json({ ok: result.rowCount === 1 });
    } catch (err) {
        console.error(err);
        res.status(500).json({ ok: false, message: "Could not remove item" });
    }
});

// ---------------------------------------------------------------------------
// friends
// ---------------------------------------------------------------------------

// Page: plain /friends redirects to /friends/<your username>
app.get("/friends", requireLogin, (req, res) => {
    res.redirect(`/friends/${encodeURIComponent(req.session.username)}`);
});

// Page: same pattern as collections
app.get("/friends/:username", requireLogin, (req, res) => {
    if (req.params.username.toLowerCase() !== req.session.username.toLowerCase()) {
        return res.redirect(`/friends/${encodeURIComponent(req.session.username)}`);
    }
    res.render("friends", { active: "friends" });
});

// Data for the My Friends and Pending Requests tabs
app.get("/api/friends", authMiddleware, async (req, res) => {
    const me = req.session.accountId;

    try {
        // Accepted friends: the other person in each friendship,
        // whichever side sent the request
        const friends = await pool.query(
            `SELECT a.username, a.profile_pic_id
             FROM friendships f
                      JOIN accounts a
                           ON a.id = CASE WHEN f.requester_id = $1
                                              THEN f.addressee_id
                                          ELSE f.requester_id END
             WHERE (f.requester_id = $1 OR f.addressee_id = $1)
               AND f.status = 'accepted'
             ORDER BY a.username`,
            [me]
        );

        // Incoming requests: people who requested me
        const pending = await pool.query(
            `SELECT a.username, a.profile_pic_id
             FROM friendships f
                      JOIN accounts a ON a.id = f.requester_id
             WHERE f.addressee_id = $1
               AND f.status = 'pending'
             ORDER BY a.username`,
            [me]
        );

        const shape = r => ({
            username: r.username,
            photo: profilePicUrl(r.profile_pic_id)
        });

        res.json({
            friends: friends.rows.map(shape),
            pending: pending.rows.map(shape)
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not load friends" });
    }
});

// Add Friends tab. No search text: people you have no friendship or request
// with yet, plus people you've already sent a request to (they stay on screen
// as "Requested"). With search text: any account whose username matches, each
// labelled with its relation to you.
app.get("/api/accounts/search", authMiddleware, async (req, res) => {
    const me = req.session.accountId;
    const q = String(req.query.q || "").trim().slice(0, 25);

    // escape LIKE wildcards so "_" and "%" are matched literally
    const pattern = `%${q.replace(/[\\%_]/g, "\\$&")}%`;

    try {
        const { rows } = await pool.query(
            `SELECT a.username, a.profile_pic_id, f.status,
                    (f.requester_id = $1) AS i_sent
             FROM accounts a
                      LEFT JOIN friendships f
                                ON (f.requester_id = $1 AND f.addressee_id = a.id)
                                    OR (f.addressee_id = $1 AND f.requester_id = a.id)
             WHERE a.id <> $1
               AND (($3::text = '' AND (f.status IS NULL
                                       OR (f.status = 'pending' AND f.requester_id = $1)))
                 OR ($3::text <> '' AND a.username ILIKE $2))
             ORDER BY a.username
                 LIMIT 30`,
            [me, pattern, q]
        );

        res.json(rows.map(r => ({
            username: r.username,
            photo: profilePicUrl(r.profile_pic_id),
            relation: r.status === "accepted" ? "friends"
                : r.status === "pending" ? (r.i_sent ? "sent" : "received")
                    : "none"
        })));
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Search failed" });
    }
});

// Send a friend request
app.post("/api/friends/request", authMiddleware, async (req, res) => {
    const target = req.body && req.body.username;
    if (typeof target !== "string" || target.length < 1 || target.length > 25) {
        return res.status(400).json({ ok: false, message: "Invalid username" });
    }

    try {
        const result = await pool.query(
            `INSERT INTO friendships (requester_id, addressee_id, status)
             SELECT me.id, a.id, 'pending'
             FROM accounts me, accounts a
             WHERE me.id = $1
               AND LOWER(a.username) = LOWER($2)
               AND a.id <> me.id
               AND NOT EXISTS (
                 SELECT 1 FROM friendships f
                 WHERE (f.requester_id = me.id AND f.addressee_id = a.id)
                    OR (f.requester_id = a.id AND f.addressee_id = me.id)
             )`,
            [req.session.accountId, target]
        );

        // rowCount 0 = no such user, yourself, or a friendship/request already exists
        res.json({ ok: result.rowCount === 1 });
    } catch (err) {
        console.error(err);
        res.status(500).json({ ok: false, message: "Could not send request" });
    }
});

// Accept or decline an incoming friend request.
// The request row already exists (requester -> me), so this updates its status.
app.post("/api/friends/respond", authMiddleware, async (req, res) => {
    const { username, action } = req.body || {};
    const status = action === "accept" ? "accepted"
        : action === "decline" ? "declined"
            : null;
    if (typeof username !== "string" || username.length < 1 || username.length > 25 || !status) {
        return res.status(400).json({ ok: false, message: "Invalid request" });
    }

    try {
        const result = await pool.query(
            `UPDATE friendships f
             SET status = $3
                 FROM accounts r
             WHERE r.id = f.requester_id
               AND LOWER(r.username) = LOWER($2)
               AND f.addressee_id = $1
               AND f.status = 'pending'`,
            [req.session.accountId, username, status]
        );
        // rowCount 0 = no pending request from that user
        res.json({ ok: result.rowCount === 1, status });
    } catch (err) {
        console.error(err);
        res.status(500).json({ ok: false, message: "Could not update request" });
    }
});

// Cancel a friend request I sent (only while it is still pending).
// Deleting the row also lets either side send a fresh request later.
app.post("/api/friends/cancel", authMiddleware, async (req, res) => {
    const target = req.body && req.body.username;
    if (typeof target !== "string" || target.length < 1 || target.length > 25) {
        return res.status(400).json({ ok: false, message: "Invalid username" });
    }

    try {
        const result = await pool.query(
            `DELETE FROM friendships f
                 USING accounts a
             WHERE a.id = f.addressee_id
               AND LOWER(a.username) = LOWER($2)
               AND f.requester_id = $1
               AND f.status = 'pending'`,
            [req.session.accountId, target]
        );
        // rowCount 0 = no pending request from me to that user
        res.json({ ok: result.rowCount === 1 });
    } catch (err) {
        console.error(err);
        res.status(500).json({ ok: false, message: "Could not cancel request" });
    }
});

// ---------------------------------------------------------------------------
// trades
// ---------------------------------------------------------------------------

let trades = [];
let nextTradeId = 1;

// helper function: must be friend to trade
async function isFriend(userA, userB) {
    const res = await pool.query(
        `SELECT 1 FROM friendships
         WHERE status = 'accepted'
           AND ((requester_id = $1 AND addressee_id = $2)
             OR (requester_id = $2 AND addressee_id = $1))`,
        [userA, userB]
    );
    return res.rows.length > 0;
}

// load your items + friend's items for the trade (on friends page)
app.get("/api/trade/items/:friendUsername", authMiddleware, async (req, res) => {
    const me = req.session.accountId;

    try {
        const friendRes = await pool.query(
            "SELECT id, username FROM accounts WHERE LOWER(username) = LOWER($1)",
            [req.params.friendUsername]
        );
        const friend = friendRes.rows[0];
        if (!friend) return res.status(404).json({ message: "Friend not found" });
        if (!(await isFriend(me, friend.id))) {
            return res.status(403).json({ message: "Only friends can trade" });
        }

        const myItems = await pool.query(
            `SELECT ci.id, i.name FROM collection_items ci
             JOIN items i ON i.id = ci.item_id
             WHERE ci.account_id = $1 ORDER BY i.name`,
            [me]
        );
        const friendItems = await pool.query(
            `SELECT ci.id, i.name FROM collection_items ci
             JOIN items i ON i.id = ci.item_id
             WHERE ci.account_id = $1 ORDER BY i.name`,
            [friend.id]
        );

        res.json({
            friendUsername: friend.username,
            myItems: myItems.rows,
            friendItems: friendItems.rows
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Could not load items" });
    }
});

// trades page: incoming requests + pending outgoing proposals
app.get("/trade", requireLogin, (req, res) => {
    const me = req.session.accountId;
    res.render("trade", {
        active: "trade",
        tradeRequests: trades.filter(t => t.receiverId === me),
        pendingRequests: trades.filter(t => t.senderId === me)
    });
});

// create trade proposal from a friend's page; go to pending req
app.post("/trade/propose", authMiddleware, async (req, res) => {
    const senderId = req.session.accountId;
    const offeredId = Number(req.body.offeredCollectionItemId);
    const requestedId = Number(req.body.requestedCollectionItemId);

    try {
        const offeredRes = await pool.query(
            `SELECT ci.id, ci.account_id, i.name, i.image
             FROM collection_items ci JOIN items i ON i.id = ci.item_id
             WHERE ci.id = $1`,
            [offeredId]
        );

        const requestedRes = await pool.query(
            `SELECT ci.id, ci.account_id, a.username, i.name, i.image
             FROM collection_items ci
             JOIN accounts a ON a.id = ci.account_id
             JOIN items i ON i.id = ci.item_id
             WHERE ci.id = $1`,
            [requestedId]
        );

        const offered = offeredRes.rows[0];
        const requested = requestedRes.rows[0];
        if (!offered || !requested) return res.status(404).json({ message: "Item not found" });
        if (offered.account_id !== senderId) return res.status(400).json({ message: "You don't own that item" });

        const receiverId = requested.account_id;
        if (!(await isFriend(senderId, receiverId))) {
            return res.status(403).json({ message: "You can only trade with friends" });
        }

        const trade = {
            id: nextTradeId++,
            senderId,
            sender_username: req.session.username,
            receiverId,
            recipient_username: requested.username,
            offered_collection_item_id: offered.id,
            offered_item_name: offered.name,
            offered_item_image: offered.image,
            requested_collection_item_id: requested.id,
            requested_item_name: requested.name,
            requested_item_image: requested.image
        };

        trades.push(trade);
        res.json({ ok: true, trade });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Could not send trade" });
    }
});

// accept trades; must be mutual firends, swap items in collections, remove proposed trade
app.post("/trade/:tradeId/accept", authMiddleware, async (req, res) => {
    const tradeId = Number(req.params.tradeId);
    const trade = trades.find(t => t.id === tradeId);

    const offeredId = trade ? trade.offered_collection_item_id : Number(req.body.offeredCollectionItemId);
    const requestedId = trade ? trade.requested_collection_item_id : Number(req.body.requestedCollectionItemId);

    try {
        const offeredRes = await pool.query("SELECT account_id FROM collection_items WHERE id = $1", [offeredId]);
        const requestedRes = await pool.query("SELECT account_id FROM collection_items WHERE id = $1", [requestedId]);
        if (!offeredRes.rows[0] || !requestedRes.rows[0]) {
            return res.status(404).json({ message: "Item not found" });
        }

        const senderId = offeredRes.rows[0].account_id;
        const receiverId = requestedRes.rows[0].account_id;
        if (!(await isFriend(senderId, receiverId))) {
            return res.status(403).json({ message: "Only friends can trade" });
        }

        await pool.query(
            "UPDATE collection_items SET account_id = $1, up_for_trade = false WHERE id = $2",
            [receiverId, offeredId]
        );

        await pool.query(
            "UPDATE collection_items SET account_id = $1, up_for_trade = false WHERE id = $2",
            [senderId, requestedId]
        );

        trades = trades.filter(t => t.id !== tradeId);
        res.json({ ok: true });
        } catch (err) {
        console.error(err);
        res.status(500).json({ message: "Could not accept trade" });
    }
});

// decline trade; remove proposal without swapping items
app.post("/trade/:tradeId/decline", authMiddleware, (req, res) => {
    const tradeId = Number(req.params.tradeId);
    trades = trades.filter(t => t.id !== tradeId);
    res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------
           

// check that the uploaded file is an image and under 2MB
function handlePfpUpload(req, res, next) {
    upload.single("profile_pic")(req, res, (err) => {
        if (!err) return next();
        return res.status(400).json({ message: "Please upload a valid PNG, JPG, or WebP under 2 MB" });
    });
}

// load the settings page with the user's current username and profile picture
app.get("/settings", requireLogin, async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT username, email, profile_pic_id FROM accounts WHERE id = $1",
            [req.session.accountId]
        );
        
        if (result.rows.length === 0) {
            return res.redirect(LOGIN_PAGE);
        }

        const acct = result.rows[0];
        res.render("settings", {
            active: "settings",
            account: acct,
            pfpUrl: profilePicUrl(acct.profile_pic_id) || "/images/profile_pic_blank.png"
        });
    } catch (err) {
        console.error(err);
        res.status(500).send("Could not load settings");
    }
});

// save a new profile picture and update the database
app.post("/api/settings/pfp", authMiddleware, handlePfpUpload, async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ message: "Choose an image first" });
    }

    const newPicId = crypto.randomBytes(16).toString("hex");

    try {
        // resize and save image to public/images
        await sharp(req.file.buffer)
            .resize(256, 256, { fit: "cover" })
            .png()
            .toFile(profilePicPath(newPicId));

        // save new image id to the user's account
        await pool.query(
            "UPDATE accounts SET profile_pic_id = $1 WHERE id = $2",
            [newPicId, req.session.accountId]
        );

        updateSession(req.cookies.token, { profilePicId: newPicId });

        res.json({
            message: "Profile picture updated!",
            profilePicId: newPicId,
            url: profilePicUrl(newPicId)
        });
    } catch (err) {
        console.error(err);
        fs.unlink(profilePicPath(newPicId), () => {});
        res.status(400).json({ message: "Could not save profile picture" });
    }
});

// update the user's username in the database
app.post("/api/settings/username", authMiddleware, async (req, res) => {
    const { newUsername, confirmUsername } = req.body || {};
    const cleanName = typeof newUsername === "string" ? newUsername.trim() : "";

    if (!cleanName || cleanName.length > 25) {
        return res.status(400).json({ message: "Username must be 1 to 25 characters" });
    }
    if (cleanName !== (typeof confirmUsername === "string" ? confirmUsername.trim() : "")) {
        return res.status(400).json({ message: "Usernames must match" });
    }
    
    try {
        await pool.query(
            "UPDATE accounts SET username = $1 WHERE id = $2",
            [cleanName, req.session.accountId]
        );

        updateSession(req.cookies.token, { username: cleanName });
        res.json({ message: "Username updated!", username: cleanName });
    } catch (err) {
        console.error(err);
        // 23505 means another account already has that username
        if (err.code === "23505") {
            return res.status(400).json({ message: "Username is already taken" });
        }
        res.status(500).json({ message: "Could not update username" });
    }
});





// "/" goes to the home page (logged-out users get bounced to login by requireLogin)
app.get("/", requireLogin, (req, res) => {
    res.redirect(`/collections/${encodeURIComponent(req.session.username)}`);
});

// check auction status when server starts
verifyAuctionEnded();

// check every 10 seconds
setInterval(verifyAuctionEnded, 10000);

server.listen(port, "0.0.0.0", () => {
    console.log(`Listening on port ${port}`);
});