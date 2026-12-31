// 砚舟小说工作台扁平标识：几何风帆与船身，纯 currentColor 继承令牌色，无渐变、无滤镜。
export function InkosLogo({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} role="img" aria-label="砚舟小说工作台">
      <path d="M12.75 2.75L20.25 14.25H12.75V2.75Z" fill="currentColor" />
      <path d="M10.75 6.5L5 14.25H10.75V6.5Z" fill="currentColor" opacity="0.55" />
      <path d="M3.25 16.25H20.75L18.25 20.5H5.75L3.25 16.25Z" fill="currentColor" />
    </svg>
  );
}
