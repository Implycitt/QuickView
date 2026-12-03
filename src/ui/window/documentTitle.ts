import { BREADCRUMB_SEPARATOR } from "../core/breadcrumb.js";

export function initDocumentTitle() {
    const breadcrumb = document.getElementById("breadcrumb");
    if (!breadcrumb) return;

    const syncTitle = () => {
        const trail = (breadcrumb.title || breadcrumb.textContent || "").trim();
        const name = trail.split(BREADCRUMB_SEPARATOR)[0] || "QuickView";
        document.title = name;
    };

    new MutationObserver(syncTitle).observe(breadcrumb, {
        attributes: true,
        attributeFilter: ["title"],
        childList: true,
        characterData: true,
        subtree: true
    });
    syncTitle();
}
