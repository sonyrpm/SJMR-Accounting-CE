import { useRef } from "react";
import { Button } from "@/components/ui";

function isSvg(file: File) {
  return file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
}

function keepsAlpha(file: File) {
  const type = (file.type || "").toLowerCase();
  const name = file.name.toLowerCase();
  return type === "image/png" || type === "image/webp" || type === "image/gif" || /\.(png|webp|gif)$/.test(name);
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Could not read image"));
    reader.readAsDataURL(file);
  });
}

function drawScaled(file: File, maxEdge: number, preserveAlpha: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { alpha: true });
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error("Could not read image"));
        return;
      }
      if (preserveAlpha) ctx.clearRect(0, 0, w, h);
      else {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(preserveAlpha ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.68));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read image"));
    };
    img.src = url;
  });
}

function readFile(file: File, preserveAlpha = false): Promise<string> {
  if (isSvg(file)) {
    return file.text().then((text) => {
      const compact = text.replace(/\s{2,}/g, " ").trim();
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(compact)}`;
    });
  }
  const alpha = preserveAlpha && keepsAlpha(file);
  if (alpha && file.size <= 1_200_000) return readAsDataUrl(file);
  return drawScaled(file, alpha ? 640 : 280, alpha);
}

export async function compactPrintImage(src: string | null | undefined): Promise<string | null> {
  if (!src) return null;
  if (src.startsWith("/") || src.startsWith("blob:") || src.startsWith("http")) return src;
  if (src.startsWith("data:image/svg")) return src;
  const alpha = /^data:image\/(png|webp|gif)/i.test(src);
  if (!alpha && src.length < 60_000) return src;
  if (alpha && src.length < 1_200_000) return src;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxEdge = alpha ? 640 : 280;
      const scale = Math.min(1, maxEdge / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { alpha: true });
      if (!ctx) {
        resolve(src);
        return;
      }
      if (alpha) ctx.clearRect(0, 0, w, h);
      else {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
      }
      ctx.drawImage(img, 0, 0, w, h);
      const next = alpha ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.68);
      resolve(next.length < src.length ? next : src);
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

export function ImageUpload({
  label,
  value,
  onChange,
  preserveAlpha = false,
}: {
  label: string;
  value: string | null | undefined;
  onChange: (url: string | null) => void;
  preserveAlpha?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="flex items-center gap-3">
      <div className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-md border border-border bg-sunken">
        {value ? <img src={value} alt="" className="h-full w-full object-contain" /> : <span className="text-[10px] text-muted">No image</span>}
      </div>
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="mt-1 flex flex-wrap gap-2">
          <Button type="button" variant="secondary" className="min-h-9 px-3 text-xs" onClick={() => ref.current?.click()}>
            {value ? "Change" : "Upload"}
          </Button>
          {value ? (
            <Button type="button" variant="ghost" className="min-h-9 px-3 text-xs" onClick={() => onChange(null)}>
              Remove
            </Button>
          ) : null}
        </div>
      </div>
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.svg"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          try {
            onChange(await readFile(file, preserveAlpha));
          } catch {
            /* ignore unreadable files */
          }
        }}
      />
    </div>
  );
}