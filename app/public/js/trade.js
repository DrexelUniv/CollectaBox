document.addEventListener("DOMContentLoaded", function () {
    let tabs = document.querySelectorAll(".trade-tab");
    let panels = document.querySelectorAll(".t-panel");

    function openTab(name) {
        tabs.forEach(t => t.classList.toggle("active", t.dataset.tab === name));
        panels.forEach(p => p.classList.toggle("active", p.id === "tab-" + name));
    }

    tabs.forEach(tab => {
        tab.addEventListener("click", () => openTab(tab.dataset.tab));
    });

    const queryTab = new URLSearchParams(window.location.search).get("tab");
    if (queryTab) openTab(queryTab);

    document.querySelectorAll(".btn-accept, .btn-decline").forEach(btn => {
        btn.addEventListener("click", async function () {
            let row = btn.closest(".trade-rows");
            let tradeId = btn.dataset.tradeId;
            let action = btn.classList.contains("btn-accept") ? "accept" : "decline";

            if (tradeId) {
                const body = action === "accept"
                    ? JSON.stringify({
                        offeredCollectionItemId: btn.dataset.offeredItemId,
                        requestedCollectionItemId: btn.dataset.requestedItemId
                    })
                    : null;

                const res = await fetch(`/trade/${tradeId}/${action}`, {
                    method: "POST",
                    headers: body ? { "Content-Type": "application/json" } : {},
                    body
                });

                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    alert(err.message || "Trade action failed");
                    return;
                }
            }

            if (row) row.remove();
        });
    });
});