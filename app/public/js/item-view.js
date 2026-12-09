const itemID = document.getElementById("item-page").dataset.itemId;

// item view
let collectionButton = document.querySelector(".add-collection");
let wishlistButton = document.querySelector(".add-wishlist");
let favoriteButton = document.querySelector(".add-favorite");
let auctionButton = document.querySelector(".to-auction");
let auctionFormOverlay = document.getElementById("form-overlay");

// auction form
let auctionForm = document.getElementById("auction-form")
let productImg = document.getElementById("product-img");
let startingPrice = document.getElementById("starting-price");
let auctionDeadline = document.getElementById("auction-deadline");
let itemCond = document.getElementById("item-quality");

// -------------------------------------------------------------------
// item view methods
// -------------------------------------------------------------------

// clicking "Add to Collection" button adds item to user's collection
collectionButton.addEventListener("click", async () => {
    try {
        const response = await fetch(`/itemView/${encodeURIComponent(itemID)}`, {
            method: "POST"
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message);
        }

        alert(data.message);

    } catch (error) {
        console.error(error);
        alert(error.message);
    }
});

// clicking "Add to Wishlist" button adds item to user's wishlist collection

wishlistButton.addEventListener("click", async () => {
    wishlistButton.disabled = true;

    try {
        const response = await fetch(`/api/wishlist`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ itemID: Number(itemID) })
        });

        const data = await response.json();

        if (!response.ok) {
            throw new Error(data.message);
        }

        wishlistButton.lastChild.textContent = "Already in Your Wishlist"; // keeps the heart icon
        wishlistButton.disabled = true;
    } catch (err) {
        console.error(err);
        wishlistButton.lastChild.textContent = " Could not add. Try again";
        wishlistButton.disabled = false;
    }
});

function showFavorite(isFavorite) {
    favoriteButton.setAttribute("aria-pressed", String(isFavorite));
    favoriteButton.querySelector("img").src = isFavorite ? "/images/star-filled.svg" : "/images/star.svg";
    favoriteButton.querySelector(".label").textContent = isFavorite ? "Remove from Favorites" : "Add to Favorites";
}

favoriteButton.addEventListener("click", async () => {
    const adding = favoriteButton.getAttribute("aria-pressed") !== "true";
    favoriteButton.disabled = true;

    try {
        const response = adding
            ? await fetch("/api/favorites", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ itemID: Number(itemID) })
            })
            : await fetch(`/api/favorites/${encodeURIComponent(itemID)}`, { method: "DELETE" });

        if (!response.ok) {
            const data = await response.json();
            throw new Error(data.message || "Could not update favorites");
        }

        showFavorite(adding);
    } catch (err) {
        console.error(err);
        alert(err.message);
    } finally {
        favoriteButton.disabled = false;
    }
});

// clicking "Put up for Auction pulls up auction form overlay"
auctionButton.addEventListener("click", () => {
    //TODO
    auctionFormOverlay.style.display = "flex";
})

// -------------------------------------------------------------------
// // auction form methods
// -------------------------------------------------------------------

// min time & date for auction form is "now"
const now = new Date();
now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
auctionDeadline.min = now.toISOString().slice(0, 16);


// clicking outside overlay closes it
auctionFormOverlay.addEventListener("click", (event) => {
    if (event.target === auctionFormOverlay) {
        auctionFormOverlay.style.display = "none";
    }
});

auctionForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    let deadline = document.getElementById("auction-deadline").value;

    const formData = new FormData(auctionForm);
    formData.set("auctionDeadline", new Date(deadline).toISOString());

    try {
        const response = await fetch(`/auctionForm/${itemID}`, {
            method: "POST",
            body: formData
        });

        const data = await response.json();

        if (!response.ok) {
            alert(data.message);
            return;
        }

        // close overlay
        auctionFormOverlay.style.display = "none";

        // navigate to auction view
        window.location.href = `/auctionItemView/${data.auctionID}`;

    } catch (error) {
        console.log("Error submitting item for auction:", error);
        alert(error.message);
    }
});
