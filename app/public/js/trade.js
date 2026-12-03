document.addEventListener("DOMContentLoaded", function () {
    let tabs = document.querySelectorAll(".trade-tab");
    let panels = document.querySelectorAll(".t-panel");

    tabs.forEach(function (tab) {
        tab.addEventListener("click", function () {
            tabs.forEach(function (t) { t.classList.remove("active"); });
            panels.forEach(function (p) { p.classList.remove("active"); });

            tab.classList.add("active");
            document.getElementById("tab-" + tab.dataset.tab).classList.add("active");
        });
    });

    document.querySelectorAll(".btn-accept, .btn-decline").forEach(function (btn) {
        btn.addEventListener("click", function () {
            let row = btn.closest(".trade-rows");
            let tradeId = btn.dataset.tradeId;
            let action = btn.classList.contains("btn-accept") ? "accept" : "decline";

            if (tradeId) {
                let body = action === "accept"
                    ? JSON.stringify({
                        offeredCollectionItemId: btn.dataset.offeredItemId,
                        requestedCollectionItemId: btn.dataset.requestedItemId
                    })
                    : null;

                fetch("/trade/" + tradeId + "/" + action, {
                    method: "POST",
                    headers: body ? { "Content-Type": "application/json" } : {},
                    body: body
                });
            }

            row.remove();
        });
    });
});