const hostelWrap = document.getElementById("hostel-name-wrap");
document.querySelectorAll('input[name="hostel_status"]').forEach((el) => {
  el.addEventListener("change", () => {
    const isHosteller = document.getElementById("hs_hostel")?.checked;
    if (hostelWrap) hostelWrap.hidden = !isHosteller;
  });
});

document.getElementById("merit-scholarship-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const status = document.getElementById("submit-status");
  if (status) {
    status.textContent = "Manual submission confirmed (synthetic test portal — zero data transmitted).";
  }
});
