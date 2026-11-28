"use strict";

const menuBtn = document.getElementById("menuBtn");
const navigation = document.getElementById("navigation");
const startBtn = document.getElementById("startBtn");

menuBtn.addEventListener("click", () => {
  const opened = navigation.classList.toggle("open");
  menuBtn.setAttribute("aria-expanded", String(opened));
});

startBtn.addEventListener("click", () => {
  document.getElementById("about").scrollIntoView({
    behavior: "smooth"
  });
});
