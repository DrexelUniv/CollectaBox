
let listings = [];
let currentFilter = "all";

const listingGrid = document.getElementById("listing-grid");
const filterButtons = document.querySelectorAll(".filter-btn");
const searchInput = document.getElementById("listing-search");
const brandFilter = document.getElementById("brand-filter");
const sortFilter = document.getElementById("sort-filter");
const listingCount = document.getElementById("listing-count");


async function loadListings() {
    try {
        const response = await fetch("/api/listings");

        if (!response.ok) {
            throw new Error("Could not retrieve listings");
        }

        const data = await response.json();

        if (!Array.isArray(data)) {
            throw new Error("Invalid listings response");
        }

        listings = data;

        populateBrandFilter();
        displayListings();

    } catch (error) {
        console.error("Error loading listings:", error);

        listingGrid.replaceChildren();

        const message = document.createElement("p");
        message.className = "no-listings";
        message.textContent = "Could not load listings.";

        listingGrid.appendChild(message);
        listingCount.textContent = "";
    }
}


function populateBrandFilter() {
    const brands = [...new Set(
        listings
            .map(item => item.brand)
            .filter(Boolean)
    )].sort((a, b) => a.localeCompare(b));

    brandFilter.innerHTML =
        '<option value="all">All Brands</option>';

    brands.forEach(brand => {
        const option = document.createElement("option");
        option.value = brand;
        option.textContent = brand;
        brandFilter.appendChild(option);
    });
}


function displayListings() {
    const searchText = searchInput.value.trim().toLowerCase();
    const selectedBrand = brandFilter.value;
    const sortValue = sortFilter.value;

    let filteredListings = listings.filter(item => {


        const matchesType =
            currentFilter === "all" ||
            (currentFilter === "auction" &&
            item.is_auction === true);

        const matchesBrand =
            selectedBrand === "all" ||
            item.brand === selectedBrand;


        const searchableText = [
            item.name,
            item.brand,
            item.series
        ].filter(Boolean).join(" ").toLowerCase();

        const matchesSearch =
            searchableText.includes(searchText);

        return matchesType && matchesBrand && matchesSearch;
    });

    filteredListings.sort((a, b) => {
        if (sortValue === "name-desc") {
            return (b.name || "").localeCompare(a.name || "");
        }

        if (sortValue === "brand") {
            return (a.brand || "").localeCompare(b.brand || "");
        }

        return (a.name || "").localeCompare(b.name || "");
    });

    listingGrid.replaceChildren();

    listingCount.textContent =
        `${filteredListings.length} listing(s) found`;

    if (filteredListings.length === 0) {
        const message = document.createElement("p");
        message.className = "no-listings";
        message.textContent = "No matching listings found.";

        listingGrid.appendChild(message);
        return;
    }

    filteredListings.forEach(item => {
        listingGrid.appendChild(createListingCard(item));
    });
}


function createListingCard(item) {
    const card = document.createElement("div");
    card.className = "listing-card";

    const image = document.createElement("img");
    image.alt = item.name || "Collectible";

    if (item.image) {
        image.src = item.image;
    }

    const info = document.createElement("div");
    info.className = "listing-info";

    const name = document.createElement("h3");
    name.textContent = item.name || "Unnamed collectible";

    const brand = document.createElement("p");
    brand.textContent = item.brand || "";

    const series = document.createElement("p");
    series.textContent = item.series || "";

    const type = document.createElement("span");

    type.className = item.is_auction
        ? "listing-type auction"
        : "listing-type non-auction";

    type.textContent = item.is_auction
        ? "Auction"
        : "Non-Auction";

    info.append(name, brand, series);

    if (item.is_auction) {
        const type = document.createElement("span");
        type.className = "listing-type auction";
        type.textContent = "Auction";

    info.appendChild(type);
    }


    if (item.is_auction) {
        const amount =
            item.current_highest_bid ?? item.starting_price;

        if (amount != null) {
            const price = document.createElement("p");
            price.className = "listing-price";

            const label = item.current_highest_bid != null
                ? "Current bid"
                : "Starting price";

            price.textContent =
                `${label}: $${Number(amount).toFixed(2)}`;

            info.appendChild(price);
        }
    }


    let destination = null;

    if (item.is_auction && item.auction_id != null) {
        destination =
            `/auctionItemView/${encodeURIComponent(item.auction_id)}`;
    } else if (!item.is_auction && item.item_id != null) {
        destination =
            `/itemView/${encodeURIComponent(item.item_id)}`;
    }

    if (destination) {
        const link = document.createElement("a");
        link.className = "listing-link";
        link.href = destination;

        link.setAttribute(
            "aria-label",
            `View ${item.name || "collectible"}`
        );

        link.append(image, info);
        card.appendChild(link);
    } else {
        card.append(image, info);
    }

    return card;
}

filterButtons.forEach(button => {
    button.addEventListener("click", () => {
        filterButtons.forEach(btn => {
            btn.classList.remove("active");
        });

        button.classList.add("active");
        currentFilter = button.dataset.filter;

        displayListings();
    });
});


searchInput.addEventListener("input", displayListings);


brandFilter.addEventListener("change", displayListings);


sortFilter.addEventListener("change", displayListings);


loadListings();
