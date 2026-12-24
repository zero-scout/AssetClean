/** 产品标志：机甲猫圆角方形图标（暗夜深蓝底 + 锻造橙耳冠 + 天青图层）。浅/深色主题统一清晰呈现。 */
export function BrandMark({ size = 28, className }: { size?: number; className?: string }) {
  const src = size > 96 ? "/brand-icon-512.png" : "/brand-icon-192.png";
  const srcSet = size > 96 ? "/brand-icon-512.png 1x" : "/brand-icon-192.png 1x, /brand-icon-512.png 2x";
  return (
    <img
      className={className ? `brand-mark ${className}` : "brand-mark"}
      src={src}
      srcSet={srcSet}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      decoding="async"
      draggable={false}
    />
  );
}
