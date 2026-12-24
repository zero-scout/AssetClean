/** 朴素的“页面不存在”：不存在的网址、没有权限的页面都显示这一个。 */
export function NotFound() {
  return (
    <div style={{ display: "grid", placeItems: "center", minHeight: "100vh", padding: 24, background: "var(--bg)" }}>
      <div className="wb-empty" style={{ border: 0, background: "transparent" }}>
        <strong>页面不存在</strong>
        <p>你访问的页面不存在，或已经被移走。</p>
        <a className="btn btn-primary" href="/">回到首页</a>
      </div>
    </div>
  );
}
