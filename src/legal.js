/**
 * Initializes the native <dialog> Legal Notice & Privacy modal with
 * progressive-enhancement light-dismiss fallback for browsers lacking closedby.
 */
export function initLegalDialog() {
    const dialog = document.getElementById("legal-dialog");
    if (!dialog) return;

    const triggers = document.querySelectorAll(".legal-trigger");
    triggers.forEach((btn) => {
        btn.addEventListener("click", () => {
            if (!dialog.open) {
                dialog.showModal();
            }
        });
    });

    if (!("closedBy" in HTMLDialogElement.prototype)) {
        const isOutside = (e) => {
            const rect = dialog.getBoundingClientRect();
            return (
                e.clientX < rect.left ||
                e.clientX > rect.right ||
                e.clientY < rect.top ||
                e.clientY > rect.bottom
            );
        };

        let pressedOutside = false;
        dialog.addEventListener("pointerdown", (e) => {
            pressedOutside = isOutside(e);
        });
        dialog.addEventListener("pointerup", (e) => {
            if (pressedOutside && isOutside(e)) {
                dialog.close();
            }
        });
    }
}
