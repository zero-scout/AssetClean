// 主应用异步读取已保存的主题，避免脚本失联时阻塞页面解析。
(function () {
  var dark = false;
  try {
    dark = localStorage.getItem("cus-theme") === "dark";
  } catch {}
  if (document.documentElement.dataset.theme) return;
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#151719" : "#FBFAF6";
  if (typeof window === "undefined") return;
  // Once load has fired, a module that never started cannot still be downloading.
  window.addEventListener("load", function () {
    var retry = document.getElementById("boot-retry");
    if (!retry || retry.dataset.started) return;
    retry.dataset.show = "1";
    try {
      if (sessionStorage.getItem("assetclean.boot-retry")) return;
      sessionStorage.setItem("assetclean.boot-retry", "1");
    } catch { return; }
    window.location.reload();
  }, { once: true });
  window.setTimeout(function () {
    var retry = document.getElementById("boot-retry");
    if (!retry) return;
    retry.dataset.show = "1";
    // A pending entry stylesheet prevents even plain HTML from painting.
    var style = document.querySelector('link[rel="stylesheet"]');
    if (style && !style.sheet) {
      retry.dataset.missingStyles = "1";
      style.remove();
    }
  }, 10000);
})();
