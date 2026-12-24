// 主应用与公开预览在首张样式表前同步应用已保存的主题。
(function () {
  var dark = false;
  try {
    dark = localStorage.getItem("cus-theme") === "dark";
  } catch {}
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#151719" : "#FBFAF6";
})();
