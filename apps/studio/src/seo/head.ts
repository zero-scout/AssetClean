/**
 * 换页面时更新 <head>：标题、描述、canonical、分享信息、robots。
 * 这个文件在主包里，只放很小的逻辑；全部页面的描述在 routes.ts 里，用到时才懒加载。
 */
function tag(selector: string, create: () => HTMLElement): HTMLElement {
  let element = document.head.querySelector<HTMLElement>(selector);
  if (!element) {
    element = create();
    document.head.appendChild(element);
  }
  return element;
}

function meta(attr: "name" | "property", key: string, content: string): void {
  tag(`meta[${attr}="${key}"]`, () => {
    const element = document.createElement("meta");
    element.setAttribute(attr, key);
    return element;
  }).setAttribute("content", content);
}

function canonical(href: string): void {
  tag('link[rel="canonical"]', () => {
    const element = document.createElement("link");
    element.rel = "canonical";
    return element;
  }).setAttribute("href", href);
}

/** 工作台、编辑器、后台、账号页、不存在的页面：不让搜索引擎收录；官网页面把它去掉。 */
export function setNoindex(noindex: boolean): void {
  const existing = document.head.querySelector('meta[name="robots"]');
  if (noindex) {
    meta("name", "robots", "noindex");
    document.head.querySelector('link[rel="canonical"]')?.remove();
    document.head.querySelector('meta[property="og:url"]')?.remove();
  }
  else existing?.remove();
}

let latest = 0;

/** 官网页面：按路径（/pricing、/docs/cli）更新标题、描述、canonical、og:*。路径不在登记表里时只去掉 noindex。 */
export function applySiteHead(path: string): void {
  const ticket = ++latest;
  setNoindex(false);
  void import("./routes").then(({ findRouteMeta }) => {
    if (ticket !== latest) return;
    const found = findRouteMeta(path);
    if (!found) return;
    const url = `${window.location.origin}${path}`;
    document.title = found.title;
    meta("name", "description", found.description);
    canonical(url);
    meta("property", "og:title", found.title);
    meta("property", "og:description", found.description);
    meta("property", "og:url", url);
  });
}

/** 离开官网页面（进工作台等）：作废还没返回的官网元信息更新。 */
export function cancelSiteHead(): void {
  latest += 1;
}
