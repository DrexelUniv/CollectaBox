const itemID = document.getElementById("item-page").dataset.itemId;

let collectionButton = document.querySelector(".add-collection");
let wishlistButton = document.querySelector(".add-wishlist");
let auctionButton = document.querySelector(".to-auction");
let auctionFormOverlay = document.getElementById("form-overlay");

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
const itemId = new URLSearchParams(window.location.search).get("id");

wishlistButton.addEventListener("click", async () => {
    //TODO
        try {
        const response = await fetch("/api/wishlist", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ itemID: itemId })
        });
        if (!response.ok) throw new Error("request failed");
        wishlistButton.lastChild.textContent = " On your wishlist"; // keeps the heart icon
        wishlistButton.disabled = true;
    } catch (err) {
        console.error(err);
        wishlistButton.lastChild.textContent = " Could not add. Try again";
    }
});

// clicking "Put up for Auction pulls up auction form overlay"
auctionButton.addEventListener("click", () => {
    //TODO
    auctionFormOverlay.style.display = "flex";
})

// clicking outside overlay closes it
auctionFormOverlay.addEventListener("click", (event) => {
    if (event.target === auctionFormOverlay) {
        auctionFormOverlay.style.display = "none";
    }
});