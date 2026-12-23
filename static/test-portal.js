document.getElementById("scholarship-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const msg = document.getElementById("submit-msg");
  if (msg) msg.textContent = "Manual submit clicked (synthetic test only — nothing sent).";
});
