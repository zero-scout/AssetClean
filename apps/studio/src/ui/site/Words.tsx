import { Fragment, type ReactNode } from "react";

/**
 * 中文标题按词换行：用浏览器自带的分词（Intl.Segmenter）在词与词之间放 <wbr>，
 * 配合 site.css 里标题的 word-break: keep-all，换行时不会把“组件”拆成“组 / 件”。
 * 标点前不放换行点，免得逗号跑到行首。浏览器不支持分词时原样显示。
 * 浏览器词库不全（比如会把“组件”分成“组|件”），所以分出来的单个汉字一律粘在前一段上，
 * 只在两个字以上的词、英文单词前换行。
 */
const SINGLE_HAN = /^[㐀-鿿]$/;
const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter("zh", { granularity: "word" }) : null;

export function Words({ children }: { children: ReactNode }) {
  if (!segmenter || typeof children !== "string") return <>{children}</>;
  const segments = [...segmenter.segment(children)];
  return (
    <>
      {segments.map((segment, index) => (
        <Fragment key={index}>
          {index > 0 && segment.isWordLike && !SINGLE_HAN.test(segment.segment) && <wbr />}
          {segment.segment}
        </Fragment>
      ))}
    </>
  );
}
