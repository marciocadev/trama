import { FileCodeCorner, FileText, Image } from "lucide-react";

const TEXT = /^(?:[^.]+|\..*|.*\.(?:md|txt|json|jsonc|ya?ml|toml|lock|csv|xml|ini|log|rst|pdf))$/i;
const IMAGE = /\.(?:png|jpe?g|gif|webp|avif|ico|icns|svg|bmp)$/i;

export function FileIcon({ name }: { name: string }) {
  const Icon = IMAGE.test(name) ? Image : TEXT.test(name) ? FileText : FileCodeCorner;
  return <Icon size={14} aria-hidden="true" className="shrink-0 text-ink-3" />;
}
