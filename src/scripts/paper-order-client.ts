/**
 * /print-on-paper/order: the browser side. The paper twin of the canvas
 * order page's script (src/pages/canvas-printing/order.astro): same upload,
 * multi-image cart, draft, sample, dock and checkout behaviour, with paper
 * and border in place of canvas, finishing and edges.
 */
import {
  MAX_UPLOAD_BYTES,
  MIN_ORDER_PPI,
  ppiAt,
  otherSideCm,
  ppiBand,
  suggestSizes,
  matchesFileShape,
  defaultSize,
  type Delivery,
  COURIER_MAX_ROLL_CM,
  estimateDates,
  formatEstimateDay,
  estimateText,
  largestSizeAt,
  MAX_CART_ITEMS,
  SPEEDS,
  type Speed,
} from "../lib/canvas-order";
import {
  BORDER_CUSTOM_MAX_CM,
  BORDER_CUSTOM_MIN_CM,
  cleanBorderCm,
  bottomBorderCm,
  fitImageCm,
  framingSummary,
  hasDeeperBottom,
  imageLimitsCm,
  isSheetName,
  marginsCm,
  standardSheet,
  type Orientation,
  type SheetName,
  paperDeliveryQuote,
  pricePaperCart,
  pricePaperLine,
  sheetSizeCm,
  type PaperOrderConfig,
} from "../lib/paper-order";

type PaperOpt = {
  id: string; name: string; brand: string; shortName: string; blurb: string; image: string | null; gsm: number;
  finish: string; texture: string; tone: string; notice: string | null;
  sellPricePerSqm: number; maxPrintWidthCm: number; maxPrintLengthCm: number;
};
const data = JSON.parse(document.getElementById("co-data")!.textContent!) as { papers: PaperOpt[]; whatsapp: string };

const form = document.querySelector<HTMLFormElement>("[data-co]")!;
const $ = <T extends HTMLElement>(sel: string) => form.querySelector<T>(sel)!;
const fileInput = $<HTMLInputElement>("[data-file]");
const drop = $("[data-drop]");
const fileCard = $("[data-file-card]");
const fileError = $("[data-file-error]");
const after = $("[data-after-upload]");
const wIn = $<HTMLInputElement>("[data-w]");
const hIn = $<HTMLInputElement>("[data-h]");
const ppiEl = $("[data-ppi]");
const sizesEl = $("[data-sizes]");
const payBtn = $<HTMLButtonElement>("[data-pay]");
const payError = $("[data-pay-error]");
const borderCustomIn = $<HTMLInputElement>("[data-bordercustom]");
const bottomOnIn = $<HTMLInputElement>("[data-bottom-on]");
const bottomIn = $<HTMLInputElement>("[data-bottom]");

const money = (n: number) => `S$${n.toLocaleString("en-SG", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
const fmtCm = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const cap = (t: string) => (t ? t[0]!.toUpperCase() + t.slice(1) : "");
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// Paper choices, cheapest first so the range reads as a ladder.
const papersByPrice = [...data.papers].sort((a, b) => a.sellPricePerSqm - b.sellPricePerSqm);
$("[data-papers]").innerHTML = papersByPrice
  .map((p, i) => {
    const specs = [p.gsm ? `${p.gsm}gsm` : "", cap((p.finish ?? "").replace("-", " ")), cap(p.texture ?? ""), cap(p.tone ?? "")].filter(Boolean).join(" · ");
    return `<label class="co-opt co-opt--canvas"><input type="radio" name="paper" value="${p.id}" ${i === 0 ? "checked" : ""} /><span>${
      p.image ? `<img src="${p.image}" alt="" loading="lazy" />` : `<i aria-hidden="true"></i>`
    }<em class="co-canvas__body">
      <b>${esc(p.name)}</b>
      <small class="co-canvas__best">${esc(p.blurb ?? "")}</small>
      ${specs ? `<small class="co-canvas__specs">${esc(specs)}</small>` : ""}
      ${p.notice ? `<small class="co-canvas__notice">${esc(p.notice)}</small>` : ""}
    </em><em class="co-price" data-delta="paper:${p.id}"></em></span></label>`;
  })
  .join("");

/* ---------- state ---------- */

let file: File | null = null;
let pxW = 0;
let pxH = 0;
let previewUrl = "";
let previewImg: HTMLImageElement | null = null;

/** mode: "fit" (sized to the image; border outside) or "standard" (fixed sheet; margin inside). Older drafts have no mode: fit. */
type ItemState = { w: string; h: string; paper: string; border: string; borderCustom: string; qty: string; mode?: string; sheet?: string; orient?: string; bottomOn?: boolean; bottom?: string; fr?: FramePrefs };
/** Framing-quote answers for one image: frame colour, mat and glazing ("help" = advise me). */
type FramePrefs = { frame: string; mat: string; glazing: string };
const framePrefs = (): FramePrefs => ({ frame: radio("framing_frame") || "help", mat: radio("framing_mat") || "help", glazing: radio("framing_glazing") || "help" });
const setFramePrefs = (f: FramePrefs) => { check("framing_frame", f.frame); check("framing_mat", f.mat); check("framing_glazing", f.glazing); };
type Item = {
  file: File; pxW: number; pxH: number;
  upload: { filePath: string; previewPath: string } | null;
  uploadDone: boolean; progress: number; error: string;
  previewUrl: string; previewImg: HTMLImageElement;
  state: ItemState | null;
  sample?: boolean;
  bytes?: number;
  uploadedAt?: number;
};
/** Funnel events for /admin/insights (Vercel Analytics). Never personal details, file names or images. */
const track = (name: string, d: Record<string, string | number> = {}) => {
  try { (window as unknown as { fapTrack?: (n: string, d: object) => void }).fapTrack?.(`Paper order: ${name}`, d); } catch {}
};
track("viewed");
/** Whether a framing quote was requested, so switching back to print only can be counted. */
let framingWasOn = false;
let summaryInView = false;
let deliveryBumped: "express" | "size" | null = null;
let typing = false;
const items: Item[] = [];
let cur: Item | null = null;
let lastCur: Item | null = null;

const radio = (name: string) => form.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)?.value ?? "";
const check = (name: string, value: string) => {
  const el = form.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
  if (el) el.checked = true;
};
const paper = () => data.papers.find((p) => p.id === radio("paper")) ?? data.papers[0]!;
const borderCustom = () =>
  Math.min(BORDER_CUSTOM_MAX_CM, Math.max(BORDER_CUSTOM_MIN_CM, Math.round((Number(borderCustomIn.value) || 3) * 10) / 10));
const borderOf = (choice: string, custom: number) => (choice === "custom" ? custom : cleanBorderCm(choice));
const border = () => borderOf(radio("border"), borderCustom());
const clampBottom = (v: unknown) => Math.min(BORDER_CUSTOM_MAX_CM, Math.max(BORDER_CUSTOM_MIN_CM, Math.round((Number(v) || 6) * 10) / 10));
/** The deeper bottom border, cm, or 0 when it's off. */
const bottomOf = (on: boolean | undefined, v: unknown) => (on ? clampBottom(v) : 0);
const bottom = () => bottomOf(bottomOnIn.checked, bottomIn.value);
const isStandard = () => radio("sizemode") === "standard";
const sheetName = (): SheetName => (isSheetName(radio("sheet")) ? (radio("sheet") as SheetName) : "A3");
const orient = (): Orientation => (radio("orient") === "landscape" ? "landscape" : "portrait");
/** End a message with one full stop, never two. */
const sentence = (t: string) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);

/* ---------- preview panel ---------- */

const previewEl = document.querySelector<HTMLElement>("[data-preview]")!;
const stage = previewEl.querySelector<HTMLElement>("[data-stage]")!;
const caption = previewEl.querySelector<HTMLElement>("[data-caption]")!;

/* ---------- upload ---------- */

function showFileError(msg: string) {
  fileError.textContent = msg;
  fileError.hidden = !msg;
}

async function readImage(f: File) {
  const bmp = await createImageBitmap(f);
  const scale = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const preview = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("preview"))), "image/jpeg", 0.85));
  const out = { w: bmp.width, h: bmp.height, preview };
  bmp.close();
  return out;
}

function put(url: string, body: Blob, type: string, onProgress?: (p: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", type);
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.send(body);
  });
}

/** Remember the form's choices for the image being edited. */
function saveState() {
  if (!cur) return;
  cur.state = {
    w: wIn.value, h: hIn.value, paper: radio("paper"), border: radio("border"), borderCustom: borderCustomIn.value,
    qty: $<HTMLInputElement>("[data-qty]").value, mode: radio("sizemode") || "fit", sheet: sheetName(), orient: orient(),
    bottomOn: bottomOnIn.checked, bottom: bottomIn.value, fr: framePrefs(),
  };
}

function renderUploadStatus(it: Item) {
  const bar = $("[data-progress-bar]");
  const status = $("[data-upload-status]");
  $("[data-retry]").hidden = !it.error || !!it.sample;
  $("[data-replace]").hidden = !!it.sample;
  $("[data-use-own]").hidden = !it.sample;
  if (it.sample) {
    $("[data-progress]").hidden = true;
    status.textContent = "";
    showFileError("");
    return;
  }
  $("[data-progress]").hidden = it.uploadDone || !!it.error;
  bar.style.width = `${Math.round(it.progress * 100)}%`;
  status.textContent = it.uploadDone ? "Uploaded ✓" : it.error ? "" : "Uploading…";
  showFileError(it.error);
}

/** Put an image into the form: its file, its choices (or sensible ones for a new image), its preview. */
function showItem(it: Item) {
  $("[data-preset-banner]").hidden = true;
  file = it.file;
  pxW = it.pxW;
  pxH = it.pxH;
  previewUrl = it.previewUrl;
  previewImg = it.previewImg;
  const s = it.state;
  if (s) {
    wIn.value = s.w;
    hIn.value = s.h;
    check("paper", s.paper);
    check("border", s.border);
    borderCustomIn.value = s.borderCustom || "3";
    bottomOnIn.checked = !!s.bottomOn;
    bottomIn.value = s.bottom || "6";
    // Each image keeps its own framing answers; older saved images keep whatever is showing.
    if (s.fr) setFramePrefs(s.fr);
    $<HTMLInputElement>("[data-qty]").value = s.qty;
    check("sizemode", s.mode === "standard" ? "standard" : "fit");
    if (s.sheet && isSheetName(s.sheet)) check("sheet", s.sheet);
    check("orient", s.orient === "landscape" ? "landscape" : s.orient === "portrait" ? "portrait" : it.pxW > it.pxH ? "landscape" : "portrait");
  } else {
    // A new image keeps the paper, border, sizing mode and sheet just chosen (sets usually match),
    // with its own size and an orientation that matches its shape.
    // A link's quantity and orientation apply to the first image only.
    $<HTMLInputElement>("[data-qty]").value = String(presetQty ?? 1);
    presetQty = null;
    check("orient", presetOrient ?? (it.pxW > it.pxH ? "landscape" : "portrait"));
    presetOrient = null;
    pickDefaultSize();
  }
  cur = lastCur = it;

  $<HTMLImageElement>("[data-thumb]").src = it.previewUrl;
  $("[data-file-name]").textContent = it.sample ? "Sample image" : it.file.name;
  $("[data-file-sub]").textContent = it.sample
    ? "Explore sizes, papers, borders and prices. Upload your own image when you're ready to order; your choices carry over."
    : `${it.pxW.toLocaleString()} × ${it.pxH.toLocaleString()} px · ${((it.bytes ?? it.file.size) / 1024 / 1024).toFixed(1)} MB`;
  renderUploadStatus(it);
  drop.hidden = true;
  $("[data-pro]").hidden = true;
  $("[data-private]").hidden = true;
  $("[data-guide]").hidden = true;
  $("[data-cancel-add]").hidden = true;
  fileCard.hidden = false;
  after.hidden = false;
  previewEl.hidden = false;
  form.classList.add("has-preview");
  update();
}

/** Back to the upload box, for another image (or the first). */
function showUpload() {
  saveState();
  cur = null;
  file = null;
  fileInput.value = "";
  showFileError("");
  drop.hidden = false;
  $("[data-pro]").hidden = false;
  $("[data-private]").hidden = false;
  $("[data-guide]").hidden = false;
  fileCard.hidden = true;
  after.hidden = true;
  previewEl.hidden = true;
  form.classList.remove("has-preview");
  $("[data-cancel-add]").hidden = !items.length;
  update();
}

let replacing: Item | null = null;
let exploringOverDraft = false;
function askAboutDraft(): boolean {
  if (exploringOverDraft && !items.some((i) => i.sample)) exploringOverDraft = false;
  if (!exploringOverDraft) return false;
  const box = $("[data-resume]");
  $("[data-resume-text]").textContent =
    "To use your own image, first resume your saved order or start a new one (this replaces the saved order).";
  box.classList.add("is-asking");
  box.scrollIntoView({ behavior: "smooth", block: "center" });
  return true;
}

/** Our sample image, as if it were a 24 MP camera file, so the sizes and prices are realistic. */
function startSample() {
  const img = new Image();
  const it: Item = {
    file: new File([], "sample.jpg", { type: "image/jpeg" }), pxW: 4200, pxH: 6000, upload: null, uploadDone: false,
    progress: 0, error: "", previewUrl: "/photos/canvas-order-sample.jpg", previewImg: img, state: null, sample: true,
  };
  img.onload = () => { if (it === cur) renderPreview(config()); };
  img.src = it.previewUrl;
  if (!draftLoaded) {
    exploringOverDraft = true;
    $("[data-resume-text]").textContent = `You're trying our sample. Your unfinished order with ${
      waiting!.items.length === 1 ? "1 image" : `${waiting!.items.length} images`
    } is saved and won't change.`;
  }
  items.push(it);
  showItem(it);
  track("sample mode", { savedOrder: exploringOverDraft ? "yes" : "no" });
}

// Info tips: one open at a time; a tap elsewhere or Escape closes them.
const closeTips = (except?: Element) =>
  document.querySelectorAll<HTMLButtonElement>(".co-tip__btn[aria-expanded=true]").forEach((b) => {
    if (b === except) return;
    b.setAttribute("aria-expanded", "false");
    (b.nextElementSibling as HTMLElement).hidden = true;
  });
document.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".co-tip__btn");
  if (b) {
    e.preventDefault();
    const open = b.getAttribute("aria-expanded") !== "true";
    closeTips(b);
    b.setAttribute("aria-expanded", String(open));
    (b.nextElementSibling as HTMLElement).hidden = !open;
    return;
  }
  if (!(e.target as HTMLElement).closest(".co-tip__pop")) closeTips();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeTips(); });

$("[data-explore-go]").addEventListener("click", (e) => {
  e.preventDefault();
  if (!items.length) startSample();
});
$("[data-use-own]").addEventListener("click", () => {
  if (askAboutDraft()) return;
  replacing = cur;
  fileInput.value = "";
  fileInput.click();
});

async function uploadItem(it: Item, f: File, preview: Blob) {
  it.error = "";
  it.progress = 0;
  if (it === cur) renderUploadStatus(it);
  track("upload started", { type: f.type === "image/png" ? "PNG" : "JPG", sizeMB: Math.round(f.size / 1024 / 1024) });
  try {
    const res = await fetch("/api/canvas-order/upload-url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: f.type, size: f.size }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || "Could not start the upload.");
    await put(j.previewUrl, preview, "image/jpeg");
    await put(j.fileUrl, f, f.type, (p) => {
      it.progress = p;
      if (it === cur) $("[data-progress-bar]").style.width = `${Math.round(p * 100)}%`;
    });
    it.upload = { filePath: j.filePath, previewPath: j.previewPath };
    it.uploadDone = true;
    it.uploadedAt = Date.now();
    it.progress = 1;
    track("upload completed");
  } catch (e) {
    it.error = e instanceof Error ? e.message : "Upload failed. Please try again.";
    track("upload failed");
  }
  if (it === cur) renderUploadStatus(it);
  update();
}
const previews = new WeakMap<Item, Blob>();
$("[data-retry]").addEventListener("click", () => {
  const it = cur;
  const pv = it && previews.get(it);
  if (it && pv) uploadItem(it, it.file, pv);
});

async function handleFile(f: File) {
  if (askAboutDraft()) return;
  showFileError("");
  if (/heic|heif/i.test(f.type) || /\.(heic|heif)$/i.test(f.name)) {
    return showFileError("That's an iPhone HEIC photo. Please save it as a JPG first: on a Mac, open it in Preview and choose File › Export › JPEG. Choosing the photo straight from your iPhone's library converts it for you.");
  }
  if (!["image/jpeg", "image/png"].includes(f.type)) return showFileError("Please choose a JPG or PNG file.");
  if (f.size > MAX_UPLOAD_BYTES) {
    return showFileError(`That file is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB. WhatsApp us and we'll arrange another way to send it.`);
  }
  let img: Awaited<ReturnType<typeof readImage>>;
  try {
    img = await readImage(f);
  } catch {
    return showFileError("We couldn't read that image. Try exporting it again as a JPG.");
  }
  const url = URL.createObjectURL(img.preview);
  const it: Item = {
    file: f, pxW: img.w, pxH: img.h, upload: null, uploadDone: false, progress: 0, error: "",
    previewUrl: url, previewImg: new Image(), state: null,
  };
  it.previewImg.onload = () => { if (it === cur) renderPreview(config()); };
  it.previewImg.src = url;

  // "Use a different image" swaps the file but keeps that image's choices (apart from its size).
  const old = replacing;
  replacing = null;
  if (old && items.includes(old)) {
    saveState();
    if (old.state) it.state = { ...old.state, w: "", h: "" };
    items[items.indexOf(old)] = it;
    URL.revokeObjectURL(old.previewUrl);
  } else {
    saveState();
    dismissDraft();
    items.push(it);
  }
  showItem(it);
  if (it.state && !it.state.w) {
    pickDefaultSize();
    update();
  }
  previews.set(it, img.preview);
  if (old?.sample) track("sample replaced with own image");
  await uploadItem(it, f, img.preview);
}

fileInput.addEventListener("change", () => fileInput.files?.[0] && handleFile(fileInput.files[0]));
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("is-over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("is-over");
  const f = e.dataTransfer?.files?.[0];
  if (f) handleFile(f);
});
$("[data-replace]").addEventListener("click", () => {
  if (askAboutDraft()) return;
  replacing = cur;
  fileInput.value = "";
  fileInput.click();
});
$("[data-add]").addEventListener("click", () => {
  if (askAboutDraft()) return;
  track("additional image added", { images: items.length + 1 });
  showUpload();
  form.querySelector(".co-step")!.scrollIntoView({ behavior: "smooth", block: "start" });
  fileInput.click();
});
$("[data-cancel-add]").addEventListener("click", () => {
  const back = lastCur && items.includes(lastCur) ? lastCur : items[items.length - 1];
  if (back) showItem(back);
});
$("[data-cart]").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-cart-edit], [data-cart-remove]");
  if (!b) return;
  const it = items[Number(b.dataset.cartEdit ?? b.dataset.cartRemove)];
  if (!it) return;
  if (b.dataset.cartEdit != null) {
    saveState();
    showItem(it);
    form.querySelector(".co-step")!.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  items.splice(items.indexOf(it), 1);
  URL.revokeObjectURL(it.previewUrl);
  if (it === cur || !cur) {
    cur = null;
    if (items.length) showItem(items[items.length - 1]!);
    else showUpload();
  } else update();
});

/* ---------- size ---------- */

function setSize(w: number, h: number) {
  wIn.value = fmtCm(w);
  hIn.value = fmtCm(h);
}

function limits() {
  return imageLimitsCm(paper(), border(), bottom());
}

function pickDefaultSize() {
  const l = limits();
  if (presetSize) {
    const p = presetSize;
    presetSize = null; // a link's size applies to the first image only
    if (applyPresetSize(p, l)) return;
  }
  const pick = defaultSize(suggestSizes(pxW, pxH, l.short, l.long));
  if (pick) setSize(pick.widthCm, pick.heightCm);
  else setSize(...(pxW >= pxH ? [30, Math.round((300 * pxH) / pxW) / 10] : [Math.round((300 * pxW) / pxH) / 10, 30]) as [number, number]);
}

/** A size from a link: used exactly when the image has that shape, otherwise the nearest listed size, with a note. */
function applyPresetSize(p: { w: number; h: number }, l: { short: number; long: number }): boolean {
  const long = Math.max(p.w, p.h);
  const short = Math.min(p.w, p.h);
  const [w, h] = pxW >= pxH ? [long, short] : [short, long];
  const note = $("[data-preset-note]");
  if (matchesFileShape(pxW, pxH, w, h) && short <= l.short && long <= l.long) {
    setSize(w, h);
    note.hidden = true;
    return true;
  }
  const list = suggestSizes(pxW, pxH, l.short, l.long);
  if (!list.length) return false;
  const near = list.reduce((a, b) =>
    Math.abs(Math.max(b.widthCm, b.heightCm) - long) < Math.abs(Math.max(a.widthCm, a.heightCm) - long) ? b : a);
  setSize(near.widthCm, near.heightCm);
  note.textContent = `${items.find((i) => i.file === file)?.sample ? "Our sample" : "Your image"} isn't quite the shape of ${fmtCm(p.w)} × ${fmtCm(p.h)} cm, so we've picked the nearest size that keeps all of it: ${fmtCm(near.widthCm)} × ${fmtCm(near.heightCm)} cm. You can type an exact size below.`;
  note.hidden = false;
  return true;
}

function renderSizes() {
  const l = limits();
  const list = suggestSizes(pxW, pxH, l.short, l.long);
  const w = Number(wIn.value);
  const h = Number(hIn.value);
  const recommended = defaultSize(list);
  sizesEl.innerHTML = list.length
    ? list
        .map((s) => {
          const on = Math.abs(s.widthCm - w) < 0.05 && Math.abs(s.heightCm - h) < 0.05;
          const rec = s === recommended;
          return `<button type="button" class="co-size ${on ? "is-on" : ""}" data-size="${s.widthCm}x${s.heightCm}">
            <b>${fmtCm(s.widthCm)} × ${fmtCm(s.heightCm)} cm</b>
            <span class="co-badge co-badge--${s.level}">${Math.round(s.ppi)} PPI</span>
            <span class="co-size__rec ${rec ? "is-rec" : ""}">${rec ? "★ Recommended" : s.tag === "sharpest" ? "Largest at 300+ PPI" : s.tag === "largest" ? "Largest at 150+ PPI" : "&nbsp;"}</span>
          </button>`;
        })
        .join("")
    : `<p class="co-error">This image is too small to print sharply as it is. Our team can often improve the resolution, so <a href="${data.whatsapp}?text=${encodeURIComponent("Hi, my image is too small to print on paper. Could you help improve the resolution?")}" target="_blank" rel="noopener">WhatsApp us your image</a> and we'll see what we can do.</p>`;
}

for (const el of [sizesEl, $("[data-lowres]")]) {
  el.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-size]");
    if (!b) return;
    const [w, h] = b.dataset.size!.split("x").map(Number);
    setSize(w!, h!);
    update();
  });
}
wIn.addEventListener("input", () => {
  const w = Number(wIn.value);
  if (w > 0) hIn.value = fmtCm(otherSideCm(pxW, pxH, w, true));
  update();
});
hIn.addEventListener("input", () => {
  const h = Number(hIn.value);
  if (h > 0) wIn.value = fmtCm(otherSideCm(pxW, pxH, h, false));
  update();
});

/* ---------- price + summary ---------- */

/**
 * The choices as a config. Standard sizing: the sheet is fixed and the image
 * is the whole picture fitted inside it (0 × 0 when the margin leaves no room).
 */
function buildConfig(s: { w: string; h: string; border: number; bottom: number; qty: string; mode?: string; sheet?: string; orient?: string }, px: [number, number]): PaperOrderConfig {
  const quantity = Math.max(1, Math.min(10, Math.floor(Number(s.qty) || 1)));
  const bottomCm = s.bottom > s.border ? s.bottom : null;
  if (s.mode === "standard") {
    const sheet = standardSheet(isSheetName(s.sheet) ? s.sheet : "A3", s.orient === "landscape" ? "landscape" : "portrait");
    const fit = fitImageCm(px[0], px[1], sheet, s.border, bottomCm) ?? { widthCm: 0, heightCm: 0 };
    return { ...fit, borderCm: s.border, bottomCm, quantity, sheet };
  }
  return { widthCm: Math.round(Number(s.w) * 10) / 10, heightCm: Math.round(Number(s.h) * 10) / 10, borderCm: s.border, bottomCm, quantity };
}
function config(): PaperOrderConfig {
  return buildConfig(
    { w: wIn.value, h: hIn.value, border: border(), bottom: bottom(), qty: $<HTMLInputElement>("[data-qty]").value, mode: radio("sizemode"), sheet: sheetName(), orient: orient() },
    [pxW, pxH],
  );
}
/** Short size text: "29.7 × 42 cm" (fit) or "A3 sheet, 29.7 × 42 cm" (standard). */
const sizeLabel = (cfg: PaperOrderConfig) =>
  cfg.sheet ? `${cfg.sheet.name} sheet, ${fmtCm(cfg.sheet.widthCm)} × ${fmtCm(cfg.sheet.heightCm)} cm` : `${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm`;

const waLink = (text: string) => `${data.whatsapp}?text=${encodeURIComponent(text)}`;
const ENHANCE_WA = waLink("Hi, I'd like to print my image larger on paper. Could you help improve the resolution?");
const borderLabel = (cfg: PaperOrderConfig) => {
  const b = cfg.borderCm;
  const bot = hasDeeperBottom(cfg) ? bottomBorderCm(cfg) : 0;
  if (cfg.sheet) {
    const parts = [b ? `min ${fmtCm(b)} cm margin` : "", bot ? `${fmtCm(bot)} cm bottom margin` : ""].filter(Boolean);
    return [`image ${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm`, ...parts].join(", ");
  }
  if (!b && !bot) return "No border";
  if (!bot) return `${fmtCm(b)} cm white border`;
  return b ? `${fmtCm(b)} cm white border, ${fmtCm(bot)} cm at the bottom` : `${fmtCm(bot)} cm white border at the bottom only`;
};
function ppiHtml(ppi: number) {
  const band = ppiBand(ppi);
  return ppi < MIN_ORDER_PPI
    ? `<b>Low resolution (${Math.round(ppi)} PPI).</b> At this size it would look noticeably soft.`
    : `<b>${band.label} (${Math.round(ppi)} PPI).</b> ${
        band.level === "great" ? "Crisp detail, even up close." : band.level === "good" ? "Suitable for normal viewing distances." : "Best viewed from further away; a little soft up close."
      }`;
}
/** Border wording follows the sizing mode: a border outside the image, or a minimum margin inside the sheet. */
function renderBorderWording(std: boolean) {
  form.querySelectorAll<HTMLElement>("[data-fit-text]").forEach((el) => (el.textContent = (std ? el.dataset.stdText : el.dataset.fitText) ?? ""));
  $("[data-border-title]").textContent = std ? "Minimum white margin" : "Border";
  $("[data-border-tip-fit]").hidden = std;
  $("[data-border-tip-std]").hidden = !std;
  $("[data-border-std-help]").hidden = !std;
  $("[data-bordercustom-label]").textContent = std ? "Minimum margin on each side" : "White border on each side";
  $("[data-bottom-label]").textContent = std ? "Bottom margin, at least" : "Bottom border";
}

function update() {
  saveState();
  if (file) updateItem();
  renderOrder();
}

/** The image being edited: its size, options and preview. */
function updateItem() {
  const std = isStandard();
  $("[data-standard]").hidden = !std;
  $("[data-fitmode]").hidden = std;
  renderBorderWording(std);
  $("[data-bordercustom-row]").hidden = radio("border") !== "custom";
  $("[data-bottom-row]").hidden = !bottomOnIn.checked;
  const side = border();
  $("[data-bottom-hint]").textContent = bottomOnIn.checked && bottom() <= side
    ? `Make it more than ${fmtCm(side)} cm, the ${std ? "margin" : "border"} on the other sides.`
    : side ? `(top and sides: ${fmtCm(side)} cm)` : "(no border on the top and sides)";
  const cfg = config();
  const lowres = $("[data-lowres]");
  let blocker = "";
  if (std) {
    updateStandard(cfg);
    if (!(cfg.widthCm >= 10 && cfg.heightCm >= 10)) blocker = "Pick a smaller margin";
    else if (ppiAt(pxW, pxH, cfg.widthCm, cfg.heightCm) < MIN_ORDER_PPI) blocker = "Pick a smaller size";
    lowres.hidden = true;
  } else if (!(cfg.widthCm >= 10 && cfg.heightCm >= 10)) {
    renderSizes();
    ppiEl.textContent = "";
    lowres.hidden = true;
    blocker = "Pick a size";
  } else {
    renderSizes();
    const ppi = ppiAt(pxW, pxH, cfg.widthCm, cfg.heightCm);
    const band = ppiBand(ppi);
    ppiEl.className = `co-ppi co-ppi--${band.level}`;
    ppiEl.innerHTML = ppiHtml(ppi);
    if (ppi < MIN_ORDER_PPI) blocker = "Pick a smaller size";
    const l = limits();
    const list = suggestSizes(pxW, pxH, l.short, l.long);
    const best = largestSizeAt(list, 150) ?? (ppi < MIN_ORDER_PPI ? largestSizeAt(list, MIN_ORDER_PPI) : undefined);
    const sharp = best && !(Math.abs(best.widthCm - cfg.widthCm) < 0.05 && Math.abs(best.heightCm - cfg.heightCm) < 0.05) ? best : undefined;
    const soft = band.level === "borderline" || band.level === "poor";
    lowres.hidden = false;
    lowres.classList.toggle("is-soft", soft);
    lowres.innerHTML = soft
      ? `${sharp ? `<button type="button" class="co-lowres__fix" data-size="${sharp.widthCm}x${sharp.heightCm}">Print at ${fmtCm(sharp.widthCm)} × ${fmtCm(sharp.heightCm)} cm ${sharp.ppi >= 150 ? "for sharp results" : "instead, the largest we can print"} <span>${Math.round(sharp.ppi)} PPI</span></button>` : ""}
         <p><b>Want it this big? We can help.</b> Our team can often improve a lower-resolution image, with careful upscaling and retouching, so it prints sharply at a larger size. <a href="${ENHANCE_WA}" target="_blank" rel="noopener">WhatsApp us your image</a> with the size you'd like and we'll tell you what's possible.</p>`
      : `<p>Want it bigger? We can often improve your image's resolution. <a href="${ENHANCE_WA}" target="_blank" rel="noopener">Ask us on WhatsApp</a>.</p>`;
  }
  const linePrice = blocker ? null : pricePaperLine(cfg, paper());
  if (!std && linePrice && !linePrice.ok) {
    // Too large for this paper with this border: say so, and offer the largest size that fits.
    const l = limits();
    const list = suggestSizes(pxW, pxH, l.short, l.long);
    const fit = list.length ? list.reduce((a, b) => (b.widthCm * b.heightCm > a.widthCm * a.heightCm ? b : a)) : null;
    lowres.hidden = false;
    lowres.classList.add("is-soft");
    lowres.innerHTML = `<p><b>${esc(sentence(linePrice.message))}</b></p>${
      fit ? `<button type="button" class="co-lowres__fix" data-size="${fit.widthCm}x${fit.heightCm}">Use ${fmtCm(fit.widthCm)} × ${fmtCm(fit.heightCm)} cm, the largest that fits <span>${Math.round(fit.ppi)} PPI</span></button>` : ""
    }`;
  }
  renderDeltas(cfg, blocker ? null : linePrice);
  renderPreview(cfg);
}

/** Standard sizing: the finished sheet and the printed image, the PPI, and each sheet's PPI at this orientation and margin. */
function updateStandard(cfg: PaperOrderConfig) {
  const fitEl = $("[data-fit]");
  const ppiStd = $("[data-ppi-std]");
  const sheet = cfg.sheet!;
  if (!(cfg.widthCm >= 10 && cfg.heightCm >= 10)) {
    fitEl.innerHTML = `<b>Finished sheet: ${fmtCm(sheet.widthCm)} × ${fmtCm(sheet.heightCm)} cm</b><small>With ${hasDeeperBottom(cfg) ? `these margins (${fmtCm(bottomBorderCm(cfg))} cm at the bottom)` : `a ${fmtCm(cfg.borderCm)} cm margin`} there's no room for a 10 cm image. Pick a smaller margin or a larger sheet.</small>`;
    ppiStd.textContent = "";
  } else {
    const m = marginsCm(cfg);
    fitEl.innerHTML = `<b>Finished sheet: ${fmtCm(sheet.widthCm)} × ${fmtCm(sheet.heightCm)} cm</b><small>Printed image: ${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm, centred${hasDeeperBottom(cfg) ? " left to right" : ""}. White margins: ${fmtCm(m.x)} cm left and right, ${m.top === m.bottom ? `${fmtCm(m.top)} cm top and bottom` : `${fmtCm(m.top)} cm top, ${fmtCm(m.bottom)} cm bottom`}.</small>`;
    const ppi = ppiAt(pxW, pxH, cfg.widthCm, cfg.heightCm);
    ppiStd.className = `co-ppi co-ppi--${ppiBand(ppi).level}`;
    ppiStd.innerHTML = ppiHtml(ppi);
  }
  form.querySelectorAll<HTMLElement>("[data-sheet-ppi]").forEach((el) => {
    const name = el.dataset.sheetPpi as SheetName;
    const sh = standardSheet(name, orient());
    const fit = fitImageCm(pxW, pxH, sh, cfg.borderCm, cfg.bottomCm);
    if (!fit || fit.widthCm < 10 || fit.heightCm < 10) { el.innerHTML = `<small>Margin too big</small>`; return; }
    if (!pricePaperLine({ ...fit, borderCm: cfg.borderCm, bottomCm: cfg.bottomCm, quantity: 1, sheet: sh }, paper()).ok) { el.innerHTML = `<small>Too large for this paper</small>`; return; }
    const ppi = ppiAt(pxW, pxH, fit.widthCm, fit.heightCm);
    el.innerHTML = `<span class="co-badge co-badge--${ppiBand(ppi).level}">${Math.round(ppi)} PPI</span>`;
  });
}

/** An image's choices, from what it saved. */
function lineOf(it: Item) {
  const s = it.state!;
  const custom = Math.min(BORDER_CUSTOM_MAX_CM, Math.max(BORDER_CUSTOM_MIN_CM, Number(s.borderCustom) || 3));
  const cfg = buildConfig({ ...s, border: borderOf(s.border, custom), bottom: bottomOf(s.bottomOn, s.bottom) }, [it.pxW, it.pxH]);
  const pp = data.papers.find((p) => p.id === s.paper) ?? data.papers[0]!;
  let issue = "";
  if (!(cfg.widthCm >= 10 && cfg.heightCm >= 10)) issue = cfg.sheet ? "The margin leaves no room for the image; pick a smaller margin" : "Pick a size";
  else if (ppiAt(it.pxW, it.pxH, cfg.widthCm, cfg.heightCm) < MIN_ORDER_PPI) issue = "Too large for this image; pick a smaller size";
  else {
    const p = pricePaperLine(cfg, pp);
    if (!p.ok) issue = p.message;
  }
  if (it.error) issue = `Upload failed: ${it.error}`;
  return { it, cfg, paper: pp, issue, fr: s.fr ?? framePrefs() };
}

function renderOrder() {
  $("[data-order-steps]").hidden = !items.length;
  $("[data-item-label]").textContent =
    items.length > 1 || (!cur && items.length) ? `Image ${cur ? items.indexOf(cur) + 1 : items.length + 1}` : cur ? "Your image" : "Start here: upload your image";
  const addBtn = $<HTMLButtonElement>("[data-add]");
  const hasSample = items.some((it) => it.sample);
  addBtn.hidden = items.length >= MAX_CART_ITEMS || !cur || hasSample;
  $("[data-add-help]").hidden = addBtn.hidden || items.length > 1;
  if (!items.length) {
    $("[data-dock]").hidden = true;
    $("[data-dock-help]").hidden = true;
    document.body.classList.remove("co-active");
    syncMobileBar();
    return;
  }

  const lines = items.filter((it) => it.state).map(lineOf);
  const sized = lines.filter((l) => l.cfg.widthCm >= 10 && l.cfg.heightCm >= 10).map((l) => l.cfg);
  const speed = (radio("speed") || "standard") as Speed;

  // Delivery: prints go rolled in a tube, so the widest sheet decides; express can't be couriered.
  const dq = paperDeliveryQuote(sized);
  const courierInput = form.querySelector<HTMLInputElement>('input[name="delivery"][value="courier"]')!;
  const noCourier = dq.courierSGD == null || speed !== "standard";
  courierInput.disabled = noCourier;
  $("[data-courier-opt]").classList.toggle("is-off", noCourier);
  $("[data-courier-price]").textContent = noCourier ? "Not available" : money(dq.courierSGD!);
  $("[data-courier-text]").textContent =
    speed !== "standard"
      ? "Not with express; pick scheduled delivery or collection."
      : dq.courierSGD == null
        ? `For rolls up to ${COURIER_MAX_ROLL_CM} cm wide.`
        : "Usually with you 2 working days after it's ready.";
  $("[data-scheduled-name]").textContent = dq.oversized ? "Scheduled delivery, oversized" : "Scheduled delivery";
  $("[data-scheduled-price]").textContent = money(dq.scheduledSGD);
  $("[data-scheduled-text]").textContent = dq.oversized
    ? "For prints over 230 × 120 cm. We'll arrange a date and time with you."
    : "We'll arrange a date and time with you.";
  if (courierInput.checked && courierInput.disabled) {
    courierInput.checked = false;
    deliveryBumped = speed !== "standard" ? "express" : "size";
  }
  const chosen = radio("delivery") as Delivery | "";
  if (chosen) deliveryBumped = null;
  // A warning only while its reason still holds: once courier is possible again, ask neutrally.
  if (deliveryBumped === "size" && dq.courierSGD != null) deliveryBumped = null;
  if (deliveryBumped === "express" && speed === "standard") deliveryBumped = null;
  const notice = $("[data-delivery-notice]");
  notice.hidden = !!chosen;
  notice.textContent = chosen
    ? ""
    : deliveryBumped === "express"
      ? `Standard courier isn't available with express production. Please choose free studio collection or scheduled delivery (${money(dq.scheduledSGD)}).`
      : deliveryBumped === "size"
        ? `Your order is now too wide for standard courier. Please choose free studio collection or scheduled delivery (${money(dq.scheduledSGD)}).`
        : "Please choose a delivery option.";
  const delivery = (chosen || "self") as Delivery;

  const framing = radio("framing") === "yes";
  $("[data-framing-note]").hidden = !framing;
  $("[data-framing-all]").hidden = items.length < 2;
  $("[data-framing-scope]").hidden = items.length < 2;
  $("[data-framing-delivery]").hidden = !framing;
  $("[data-framing-details]").hidden = !framing;
  $("[data-framing-per-image]").hidden = items.length < 2;

  const ready = lines.every((l) => !l.issue);
  const price = ready ? pricePaperCart(lines, delivery, speed) : null;

  const single = items.length === 1;
  $("[data-cart]").innerHTML = lines
    .map((l, i) => {
      const editing = l.it === cur;
      const status = l.it.sample
        ? `<span class="co-cart__wait">Sample image: upload your own to order</span>`
        : l.issue
          ? `<span class="co-cart__issue">${esc(l.issue)}</span>`
          : !l.it.uploadDone
            ? `<span class="co-cart__wait">Uploading ${Math.round(l.it.progress * 100)}%</span>`
            : "";
      const lineTotal = price?.ok ? money(price.lineSGD[i]!) : "";
      return `<div class="co-cart__row ${editing ? "is-editing" : ""}">
        <img src="${l.it.previewUrl}" alt="" />
        <div class="co-cart__info">
          <b>${single ? "" : `${i + 1}. `}${sizeLabel(l.cfg)}${l.cfg.quantity > 1 ? ` × ${l.cfg.quantity}` : ""}</b>
          <small>${esc(l.paper.name)} · ${borderLabel(l.cfg)}</small>
          ${status}
        </div>
        <div class="co-cart__side">
          <b>${lineTotal}</b>
          ${single ? "" : editing ? `<span class="co-cart__editing">Editing above</span>` : `<button type="button" class="co-link" data-cart-edit="${i}">Edit</button>`}
          ${single ? "" : `<button type="button" class="co-link co-link--quiet" data-cart-remove="${i}">Remove</button>`}
        </div>
      </div>`;
    })
    .join("");

  // Speed prices: a percentage of the prints.
  const itemsSGD = price?.ok ? price.itemsSGD : null;
  form.querySelectorAll<HTMLElement>("[data-speed-price]").forEach((el) => {
    const k = el.dataset.speedPrice as Speed;
    el.textContent = k === "standard" ? "Included" : itemsSGD == null ? `+${SPEEDS[k].pct}%` : `+${money(Math.ceil((itemsSGD * SPEEDS[k].pct) / 100))}`;
  });

  const proofOn = $<HTMLInputElement>("[data-proof]").checked;
  const now = new Date();
  form.querySelectorAll<HTMLElement>("[data-speed-eta]").forEach((el) => {
    const e = estimateDates(now, el.dataset.speedEta as Speed, "self", proofOn);
    el.textContent = `Estimated ${formatEstimateDay(e.readyTo)}`;
  });
  const etaText = estimateText(now, speed, chosen, proofOn);
  $("[data-eta]").hidden = !chosen;
  $("[data-eta-main]").textContent = `Estimated: ${etaText.charAt(0).toLowerCase()}${etaText.slice(1)}.`;
  $("[data-eta-proof]").hidden = !proofOn;

  const sum = $("[data-summary-lines]");
  const total = $("[data-total]");
  const firstIssue = lines.findIndex((l) => l.issue);
  if (!price || !price.ok) {
    const msg = price && !price.ok ? price.message : firstIssue >= 0 ? sentence(`${single ? "" : `Image ${firstIssue + 1}: `}${lines[firstIssue]!.issue}`) : "";
    sum.innerHTML = msg ? `<p class="co-error">${esc(msg)}</p>` : "";
    total.textContent = "—";
  } else {
    sum.innerHTML =
      lines
        .map((l, i) => {
          const sheet = sheetSizeCm(l.cfg);
          return `<div><span>${single ? "Paper print" : `Image ${i + 1}`}, ${sizeLabel(l.cfg)}${l.cfg.quantity > 1 ? ` × ${l.cfg.quantity}` : ""}</span><b>${money(price.lineSGD[i]!)}</b></div>
             <div class="co-summary__sub"><span>${esc(l.paper.name)} · ${borderLabel(l.cfg)}${!l.cfg.sheet && bottomBorderCm(l.cfg) ? ` (${fmtCm(sheet.widthCm)} × ${fmtCm(sheet.heightCm)} cm sheet)` : ""}</span></div>`;
        })
        .join("") +
      (price.minimumTopUpSGD ? `<div><span>Minimum order top-up (orders start at S$30)</span><b>${money(price.minimumTopUpSGD)}</b></div>` : "") +
      `<div><span>${speed === "standard" ? "Standard production, 3 to 5 working days" : SPEEDS[speed].label}</span><b>${price.expressSGD ? money(price.expressSGD) : "Included"}</b></div>` +
      (proofOn ? `<div><span>Digital proof before printing</span><b>Free</b></div>` : "") +
      (framing
        ? `<div class="co-summary__framing"><span>✓ Custom framing quote requested</span><b>Not in this total</b></div>` +
          lines.map((l, i) => `<div class="co-summary__sub"><span>${single ? "" : `Image ${i + 1}: `}${esc(framingSummary(l.fr))}</span></div>`).join("") +
          `<div class="co-summary__sub"><span>Quoted separately, with no obligation to proceed.</span></div>`
        : "") +
      (!chosen
        ? `<div class="co-summary__need"><span>Delivery: please choose an option</span><b>—</b></div>`
        : `<div><span>${delivery === "courier" ? "Courier delivery, rolled in a tube" : delivery === "scheduled" ? (dq.oversized ? "Scheduled delivery, oversized" : "Scheduled delivery") : "Collect from our studio"}</span><b>${price.deliverySGD ? money(price.deliverySGD) : "Free"}</b></div>`);
    if (chosen) sum.innerHTML += `<div class="co-summary__sub co-summary__eta"><span>Estimated: ${esc(etaText.charAt(0).toLowerCase() + etaText.slice(1))}${framing ? ". We'll hold it until you've decided on framing" : ""}</span></div>`;
    total.textContent = money(price.totalSGD);
  }
  const allUploaded = items.every((it) => it.uploadDone);
  payBtn.disabled = hasSample || !allUploaded || !price?.ok || !chosen;
  payBtn.textContent = hasSample
    ? "Upload your own image to order"
    : !chosen
      ? "Choose a delivery option"
      : !allUploaded
        ? "Waiting for upload…"
        : price?.ok
          ? `Continue to secure payment · ${money(price.totalSGD)}`
          : "Continue to secure payment";

  const totalText = price?.ok ? money(price.totalSGD) : "—";
  const dockLabel = single
    ? `${lines[0]!.cfg.sheet ? lines[0]!.cfg.sheet.name : `${fmtCm(lines[0]!.cfg.widthCm)} × ${fmtCm(lines[0]!.cfg.heightCm)} cm`} · ${lines[0]!.paper.name.replace("Hahnemühle ", "")}`
    : `${lines.length} images`;
  const label = chosen
    ? `${dockLabel}${speed !== "standard" ? " · express" : ""}${price?.ok && price.deliverySGD ? " · delivery" : ""}`
    : `Subtotal, before delivery · ${dockLabel}`;
  $("[data-total-label]").textContent = chosen ? (framing ? "Total payable today" : "Total") : "Subtotal (before delivery)";
  $("[data-dock]").hidden = false;
  $("[data-dock-help]").hidden = false;
  $("[data-dock-label]").textContent = label;
  $("[data-dock-total]").textContent = totalText;
  $("[data-mbar-label]").textContent = label;
  $("[data-mbar-total]").textContent = totalText;
  form.querySelectorAll<HTMLButtonElement>("[data-go-checkout]").forEach((b) => {
    b.textContent = hasSample ? "Upload your image" : b.closest("[data-mbar]") ? "Continue" : "Continue to checkout";
  });
  syncMobileBar();
  saveDraftSoon();
  document.body.classList.toggle("co-active", items.length > 0);
}

/** What each choice costs at this size: each paper's price, and the difference for each border. */
function renderDeltas(cfg: PaperOrderConfig, current: ReturnType<typeof pricePaperLine> | null) {
  const cells = form.querySelectorAll<HTMLElement>("[data-delta]");
  // No size yet, or too large for the image: nothing to compare.
  if (!current) {
    cells.forEach((el) => (el.innerHTML = ""));
    return;
  }
  // The current choice may not fit (e.g. too wide for this paper); other papers and borders still show their price.
  const base = current && current.ok ? current.subtotalSGD : null;
  const diff = (n: number) => (Math.abs(n) < 0.5 ? "Same price" : `${n > 0 ? "+" : "−"}${money(Math.abs(n))}`);
  cells.forEach((el) => {
    const [kind, id] = el.dataset.delta!.split(":") as [string, string];
    let p: ReturnType<typeof pricePaperLine> | null = null;
    let on = false;
    if (kind === "paper") {
      const pp = data.papers.find((x) => x.id === id)!;
      on = pp.id === paper().id;
      p = pricePaperLine(cfg, pp);
    } else if (kind === "border") {
      on = id === radio("border");
      const b = borderOf(id, borderCustom());
      const std = !!cfg.sheet;
      const bot = bottom() > b ? bottom() : null;
      // Standard sizing: a different margin changes the fitted image, not the sheet.
      const fit = std ? fitImageCm(pxW, pxH, cfg.sheet!, b, bot) : null;
      p = std && (!fit || fit.widthCm < 10 || fit.heightCm < 10) ? null : pricePaperLine({ ...cfg, ...(fit ?? {}), borderCm: b, bottomCm: bot }, paper());
    } else if (kind === "bottom") {
      // The tick box: show what adding the deeper bottom costs, or "Selected".
      on = bottomOnIn.checked && hasDeeperBottom(cfg);
      if (cfg.sheet) { el.textContent = on ? "Selected" : "Same price"; el.classList.remove("is-more", "is-less"); return; }
      const alt = clampBottom(bottomIn.value);
      const withB = pricePaperLine({ ...cfg, bottomCm: alt > cfg.borderCm ? alt : null }, paper());
      const without = pricePaperLine({ ...cfg, bottomCm: null }, paper());
      if (!withB.ok || !without.ok) { el.textContent = withB.ok ? "" : "Too large"; el.classList.remove("is-more", "is-less"); return; }
      const d = withB.subtotalSGD - without.subtotalSGD;
      el.textContent = on ? "Selected" : diff(d);
      el.classList.toggle("is-more", !on && d >= 0.5);
      el.classList.remove("is-less");
      return;
    }
    if (!p || !p.ok) {
      el.innerHTML = kind === "paper" ? `<small>Too large for this paper</small>` : kind === "border" ? "Too wide" : "";
      el.classList.remove("is-more", "is-less");
      return;
    }
    if (kind === "paper") {
      el.innerHTML = `<b>${money(p.subtotalSGD)}</b><small>${on ? "Selected" : base == null ? "" : diff(p.subtotalSGD - base)}</small>`;
    } else {
      el.textContent = on ? "Selected" : base == null ? "" : diff(p.subtotalSGD - base);
    }
    el.classList.toggle("is-more", !on && base != null && p.subtotalSGD - base >= 0.5);
    el.classList.toggle("is-less", !on && base != null && p.subtotalSGD - base <= -0.5);
  });
}

form.addEventListener("change", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.name === "bordercustom") borderCustomIn.value = String(borderCustom());
  if (t.name === "bottomcustom") bottomIn.value = String(clampBottom(bottomIn.value));
  // A size that no longer fits the paper (e.g. after adding a border) is kept, never silently changed:
  // updateItem explains why and offers the largest size that fits.
  update();
});
form.addEventListener("input", (e) => {
  if ((e.target as HTMLElement).matches("[data-qty], [data-bordercustom], [data-bottom]")) update();
});

/* ---------- preview ---------- */

/** Room kept round the sheet, so a border never rescales the image. */
const RESERVE_CM = 6;

/**
 * Indicative framing for the preview: only when a framing quote is requested
 * and a frame colour or mat has actually been picked. Representative widths
 * only; the print's real size and price never change.
 */
type FrameLook = { frame: string; mat: string; frameCm: number; matCm: number };
function frameLook(cfg: PaperOrderConfig): FrameLook | null {
  if (radio("framing") !== "yes") return null;
  const { frame, mat } = framePrefs();
  const hasMat = mat !== "help" && mat !== "none";
  if (frame === "help" && !hasMat) return null;
  const s = sheetSizeCm(cfg);
  const long = Math.max(s.widthCm, s.heightCm);
  return { frame, mat, frameCm: Math.min(4, Math.max(2, long * 0.035)), matCm: hasMat ? Math.min(10, Math.max(5, Math.round(long * 0.12))) : 0 };
}
const MAT_FILL: Record<string, string> = { white: "#fdfdfb", offwhite: "#efe8d8", black: "#222222" };
function frameFill(x: CanvasRenderingContext2D, frame: string, ox: number, oy: number, ow: number, oh: number): string | CanvasGradient {
  if (frame === "black") return "#1c1c1c";
  if (frame === "white") return "#f2f0eb";
  const g = x.createLinearGradient(ox, oy, ox + ow, oy + oh);
  if (frame === "natural") { g.addColorStop(0, "#d6b98f"); g.addColorStop(0.5, "#c4a175"); g.addColorStop(1, "#d9bf97"); }
  else { g.addColorStop(0, "#d9bf7f"); g.addColorStop(0.35, "#9c7f45"); g.addColorStop(0.65, "#c9ab68"); g.addColorStop(1, "#8a6d38"); }
  return g;
}

function scaleFor(cfg: PaperOrderConfig, availW: number, availH: number, look: FrameLook | null = null) {
  const pad = look ? 2 * (look.frameCm + look.matCm) : 0;
  // A fixed sheet fills the stage; otherwise room is kept round the image so a border never rescales it.
  if (cfg.sheet) return Math.min(availW / (cfg.sheet.widthCm + 8 + pad), availH / (cfg.sheet.heightCm + 8 + pad));
  const r = Math.max(RESERVE_CM, bottomBorderCm(cfg) + 1);
  return Math.min(availW / (cfg.widthCm + 2 * r + pad), availH / (cfg.heightCm + 2 * r + pad));
}

/** The print flat: the white sheet, the image on it, the image size above and left, the sheet size below and right. */
function drawSheet(cfg: PaperOrderConfig, availW: number, availH: number) {
  const img = previewImg!;
  const label = 34;
  const sheet = sheetSizeCm(cfg);
  const m = marginsCm(cfg);
  const hasSheet = !!cfg.sheet || bottomBorderCm(cfg) > 0;
  const overallRoom = hasSheet ? label : 0;
  const look = frameLook(cfg);
  const k = scaleFor(cfg, availW - 70 - overallRoom, availH - 60 - overallRoom, look);
  // Frame and mat sit round the sheet; pad is their total width on each side, in px.
  const pad = look ? (look.frameCm + look.matCm) * k : 0;
  // by0: top margin, byB: bottom margin (deeper when a signing border is set).
  const W = cfg.widthCm * k, H = cfg.heightCm * k, bx = m.x * k, by0 = m.top * k, byB = m.bottom * k;
  // Room round the image on each axis: a fixed sheet's own margins plus 4 cm, or the usual reserve.
  const reserveX = cfg.sheet ? bx + 4 * k : Math.max(RESERVE_CM, bottomBorderCm(cfg) + 1) * k;
  const reserveY = cfg.sheet ? (by0 + byB) / 2 + 4 * k : reserveX;
  const cw = Math.round(W + 2 * reserveX + 2 * pad + label + 10 + overallRoom);
  const ch = Math.round(H + 2 * reserveY + 2 * pad + label + 10 + overallRoom);
  const dpr = window.devicePixelRatio || 1;
  const c = document.createElement("canvas");
  c.width = cw * dpr; c.height = ch * dpr;
  c.style.width = `${cw}px`; c.style.height = `${ch}px`;
  const x = c.getContext("2d")!;
  x.scale(dpr, dpr);
  // The sheet (not the image) is centred, so a deeper bottom border shows as extra space below.
  const fx = label + (cw - label - overallRoom - W) / 2 - 5, fy = label + (ch - label - overallRoom - (H + by0 + byB)) / 2 - 5 + by0;

  const sx = fx - bx, sy = fy - by0, sw = W + 2 * bx, sh = H + by0 + byB;
  if (look) {
    // Indicative frame, then mat (with a bevelled window at the sheet's edge), then the paper.
    const fk = look.frameCm * k, mk = look.matCm * k;
    const ox = sx - pad, oy = sy - pad, ow = sw + 2 * pad, oh = sh + 2 * pad;
    if (look.frame !== "help") {
      x.save();
      x.shadowColor = "rgba(0,0,0,.28)"; x.shadowBlur = 16; x.shadowOffsetY = 6;
      x.fillStyle = frameFill(x, look.frame, ox, oy, ow, oh);
      x.fillRect(ox, oy, ow, oh);
      x.restore();
      // Light on the top and left, shade on the bottom and right, and the mitred corners.
      x.save();
      x.fillStyle = "rgba(255,255,255,.10)";
      x.beginPath(); x.moveTo(ox, oy); x.lineTo(ox + ow, oy); x.lineTo(ox + ow - fk, oy + fk); x.lineTo(ox + fk, oy + fk); x.closePath(); x.fill();
      x.fillStyle = "rgba(0,0,0,.12)";
      x.beginPath(); x.moveTo(ox + ow, oy + oh); x.lineTo(ox, oy + oh); x.lineTo(ox + fk, oy + oh - fk); x.lineTo(ox + ow - fk, oy + oh - fk); x.closePath(); x.fill();
      x.strokeStyle = look.frame === "white" ? "rgba(0,0,0,.14)" : "rgba(0,0,0,.3)"; x.lineWidth = 1;
      x.strokeRect(ox + 0.5, oy + 0.5, ow - 1, oh - 1);
      x.strokeRect(ox + fk - 0.5, oy + fk - 0.5, ow - 2 * fk + 1, oh - 2 * fk + 1);
      x.restore();
    } else {
      // Frame colour still to be advised: a dashed outline only.
      x.save(); x.setLineDash([6, 5]); x.strokeStyle = "#8f8a7f"; x.lineWidth = 1.5;
      x.strokeRect(ox + 0.75, oy + 0.75, ow - 1.5, oh - 1.5); x.restore();
    }
    if (mk) {
      x.fillStyle = MAT_FILL[look.mat] ?? MAT_FILL.white!;
      x.fillRect(sx - mk, sy - mk, sw + 2 * mk, sh + 2 * mk);
      // The bevel: a thin white core round the window, so the mat reads apart from the print's own border.
      const bv = Math.max(2, Math.min(4, 0.35 * k));
      x.fillStyle = look.mat === "black" ? "#f1eee6" : "#ffffff";
      x.fillRect(sx - bv, sy - bv, sw + 2 * bv, sh + 2 * bv);
      x.strokeStyle = "rgba(0,0,0,.22)"; x.lineWidth = 1;
      x.strokeRect(sx - bv - 0.5, sy - bv - 0.5, sw + 2 * bv + 1, sh + 2 * bv + 1);
    }
    x.fillStyle = "#f8f6f0";
    x.fillRect(sx, sy, sw, sh);
    x.strokeStyle = "rgba(0,0,0,.12)"; x.lineWidth = 1;
    x.strokeRect(sx - 0.5, sy - 0.5, sw + 1, sh + 1);
  } else {
    // Sheet, with a soft shadow, then the image.
    x.save();
    x.shadowColor = "rgba(0,0,0,.18)"; x.shadowBlur = 18; x.shadowOffsetY = 6;
    x.fillStyle = "#fcfbf8";
    x.fillRect(sx, sy, sw, sh);
    x.restore();
  }
  x.drawImage(img, fx, fy, W, H);

  x.fillStyle = "#3f3f3f"; x.strokeStyle = "#9a958a"; x.lineWidth = 1;
  x.font = "600 13px Nunito, system-ui, sans-serif";
  x.textAlign = "center"; x.textBaseline = "middle";
  const tag = (t: string, cx: number, cy: number, rot: boolean, bg: string) => {
    x.save(); x.translate(cx, cy); if (rot) x.rotate(-Math.PI / 2);
    const tw = x.measureText(t).width + 12;
    x.fillStyle = bg; x.fillRect(-tw / 2, -9, tw, 18);
    x.fillStyle = "#3f3f3f"; x.fillText(t, 0, 0);
    x.restore();
  };
  const hLine = (x0: number, x1: number, y: number) => { x.beginPath(); x.moveTo(x0, y); x.lineTo(x1, y); x.moveTo(x0, y - 5); x.lineTo(x0, y + 5); x.moveTo(x1, y - 5); x.lineTo(x1, y + 5); x.stroke(); };
  const vLine = (y0: number, y1: number, xx: number) => { x.beginPath(); x.moveTo(xx, y0); x.lineTo(xx, y1); x.moveTo(xx - 5, y0); x.lineTo(xx + 5, y0); x.moveTo(xx - 5, y1); x.lineTo(xx + 5, y1); x.stroke(); };
  const ty = fy - by0 - pad - 16;
  hLine(fx, fx + W, ty);
  tag(`${fmtCm(cfg.widthCm)} cm${hasSheet ? " image" : ""}`, fx + W / 2, ty, false, "#f3f0e9");
  const tx = fx - bx - pad - 16;
  vLine(fy, fy + H, tx);
  tag(`${fmtCm(cfg.heightCm)} cm${hasSheet ? " image" : ""}`, tx, fy + H / 2, true, "#f3f0e9");
  if (hasSheet) {
    const by = fy + H + byB + pad + 16;
    hLine(fx - bx, fx + W + bx, by);
    tag(`${fmtCm(sheet.widthCm)} cm sheet`, fx + W / 2, by, false, "#fff");
    const rx = fx + W + bx + pad + 16;
    vLine(fy - by0, fy + H + byB, rx);
    tag(`${fmtCm(sheet.heightCm)} cm sheet`, rx, fy - by0 + (H + by0 + byB) / 2, true, "#fff");
    // Label the deeper bottom border inside it, where the signature goes.
    if (hasDeeperBottom(cfg) && byB >= 22) {
      x.save(); x.font = "600 12px Nunito, system-ui, sans-serif"; x.fillStyle = "#9a958a";
      x.fillText(`${fmtCm(m.bottom)} cm`, fx + W / 2, fy + H + byB / 2);
      x.restore();
    }
  }
  return c;
}

function renderPreview(cfg: PaperOrderConfig) {
  if (!previewUrl || !previewImg?.complete) return;
  if (!(cfg.widthCm > 0 && cfg.heightCm > 0)) { stage.replaceChildren(); caption.textContent = ""; return; }
  const availW = stage.clientWidth || 600;
  const availH = stage.clientHeight || 520;
  const sizeText = `${fmtCm(cfg.widthCm)} × ${fmtCm(cfg.heightCm)} cm`;
  const sheet = sheetSizeCm(cfg);
  stage.replaceChildren(drawSheet(cfg, availW, availH));
  caption.textContent = cfg.sheet
    ? `${cfg.sheet.name} ${cfg.sheet.orientation} sheet, ${fmtCm(sheet.widthCm)} × ${fmtCm(sheet.heightCm)} cm: your whole image at ${sizeText}, centred with white margins, on ${paper().name}. Nothing is cropped.`
    : hasDeeperBottom(cfg)
    ? `${sizeText} image with ${cfg.borderCm ? `a ${fmtCm(cfg.borderCm)} cm white border and ` : ""}${fmtCm(bottomBorderCm(cfg))} cm at the bottom for signing: a ${fmtCm(sheet.widthCm)} × ${fmtCm(sheet.heightCm)} cm sheet, on ${paper().name}.`
    : cfg.borderCm
    ? `${sizeText} image with a ${fmtCm(cfg.borderCm)} cm white border: a ${fmtCm(sheet.widthCm)} × ${fmtCm(sheet.heightCm)} cm sheet, on ${paper().name}.`
    : `${sizeText} on ${paper().name}, trimmed to the image.`;
  const look = frameLook(cfg);
  const frameNote = $("[data-frame-note]");
  frameNote.hidden = radio("framing") !== "yes";
  if (look) {
    const f = framePrefs();
    const what = [f.frame === "help" ? "frame colour to be advised" : `${f.frame === "natural" ? "natural wood" : f.frame} frame`,
      f.mat === "help" ? "mat to be advised" : f.mat === "none" ? "no mat" : `${f.mat === "offwhite" ? "off-white" : f.mat} mat`].join(", ");
    frameNote.textContent = `Shown: ${what}. Indicative framing preview. Final frame profile, mat width, overall dimensions and pricing will be confirmed in your custom framing quotation.`;
  } else {
    frameNote.textContent = "Pick a frame colour or mat to see an indicative framing preview. Final frame profile, mat width, overall dimensions and pricing will be confirmed in your custom framing quotation.";
  }
  if (cfg.sheet && hasDeeperBottom(cfg)) caption.textContent = caption.textContent.replace("centred with white margins", "with a deeper margin at the bottom for signing");
}

window.addEventListener("resize", () => file && renderPreview(config()));

/* ---------- saved draft: resume an unfinished order ----------
 * Kept in this browser only: the choices and the private storage paths of
 * uploads already made, plus file name, size and pixel dimensions. Never
 * the image itself or any contact details.
 */
const DRAFT_KEY = "fap-paper-draft";
const DRAFT_MAX_MS = 6 * 24 * 60 * 60 * 1000;
type DraftItem = { filePath: string; previewPath: string; fileName: string; bytes: number; pxW: number; pxH: number; uploadedAt: number; state: ItemState };
type Draft = { v: 1; savedAt: number; items: DraftItem[]; speed: string; delivery: string; framing?: string; framingPrefs?: Record<string, string> };
let draftTimer = 0;
let draftLoaded = false;
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = window.setTimeout(saveDraft, 400);
}
function saveDraft() {
  if (!draftLoaded) return;
  const keep = items.filter((it) => !it.sample && it.uploadDone && it.upload && it.state);
  try {
    if (!keep.length) return localStorage.removeItem(DRAFT_KEY);
    const d: Draft = {
      v: 1,
      savedAt: Date.now(),
      items: keep.map((it) => ({
        filePath: it.upload!.filePath, previewPath: it.upload!.previewPath, fileName: it.file.name,
        bytes: it.bytes ?? it.file.size, pxW: it.pxW, pxH: it.pxH, uploadedAt: it.uploadedAt ?? Date.now(), state: it.state!,
      })),
      speed: radio("speed") || "standard",
      delivery: radio("delivery"),
      framing: radio("framing") || "no",
      // The framing answers (not the free-text note) come back with the draft.
      framingPrefs: { frame: radio("framing_frame"), mat: radio("framing_mat"), glazing: radio("framing_glazing") },
    };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
  } catch {}
}
function readDraft(): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null") as Draft | null;
    if (!d || d.v !== 1 || !Array.isArray(d.items)) return null;
    d.items = d.items.filter((x) => Date.now() - x.uploadedAt < DRAFT_MAX_MS);
    return d.items.length ? d : null;
  } catch {
    return null;
  }
}

/*
 * Links can preselect choices, e.g. from the landing page:
 * ?paper=<slug> &size=40x60 &border=0|2|5|<cm> &sample=1
 */
const params = new URLSearchParams(location.search);
const presetPaper = params.get("paper");
if (presetPaper && data.papers.some((p) => p.id === presetPaper)) check("paper", presetPaper);
const presetBorder = params.get("border");
if (presetBorder) {
  const n = cleanBorderCm(presetBorder);
  if (["0", "2", "5"].includes(String(n))) check("border", String(n));
  else if (n) { check("border", "custom"); borderCustomIn.value = String(n); }
}
// ?sheet=A3 &orient=landscape opens standard paper sizing.
let presetOrient: Orientation | null = null;
// ?qty=2 (1 to 10) for the first image; ?framing=1 preselects the framing-quote request (still optional).
const qtyParam = Math.floor(Number(params.get("qty")));
let presetQty: number | null = qtyParam >= 1 && qtyParam <= 10 ? qtyParam : null;
if (params.get("framing") === "1") { check("framing", "yes"); framingWasOn = true; }
const presetSheet = (params.get("sheet") ?? "").toUpperCase();
if (isSheetName(presetSheet)) {
  check("sizemode", "standard");
  check("sheet", presetSheet);
  if (params.get("orient") === "landscape" || params.get("orient") === "portrait") presetOrient = params.get("orient") as Orientation;
}
const sizeMatch = /^(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)$/.exec(params.get("size") ?? "");
let presetSize: { w: number; h: number } | null =
  sizeMatch && Number(sizeMatch[1]) >= 10 && Number(sizeMatch[2]) >= 10 ? { w: Number(sizeMatch[1]), h: Number(sizeMatch[2]) } : null;
{
  const bits: string[] = [];
  if (isSheetName(presetSheet)) bits.push(`${presetSheet} paper size`);
  else if (presetSize) bits.push(`${fmtCm(presetSize.w)} × ${fmtCm(presetSize.h)} cm`);
  const pp = data.papers.find((p) => p.id === presetPaper);
  if (pp) bits.push(pp.name);
  if (presetBorder && cleanBorderCm(presetBorder)) bits.push(`${fmtCm(cleanBorderCm(presetBorder))} cm white border`);
  if (presetQty && presetQty > 1) bits.push(`${presetQty} copies`);
  if (params.get("framing") === "1") bits.push("custom framing quote requested");
  if (bits.length && params.get("sample") !== "1") {
    const b = $("[data-preset-banner]");
    b.textContent = `Your choices are ready: ${bits.join(" · ")}. Add your image and we'll keep them; you can change anything.`;
    b.hidden = false;
  }
}
// Where the visitor came from on our own site (a path only, never a full URL), so landing-page traffic shows up.
const fromPath = (() => { try { const r = new URL(document.referrer); return r.origin === location.origin ? r.pathname : r.hostname ? "external" : ""; } catch { return ""; } })();
if (params.toString() || fromPath) {
  track("order link", {
    paper: presetPaper ?? "", size: params.get("size") ?? "", sheet: isSheetName(presetSheet) ? presetSheet : "",
    border: presetBorder ?? "", qty: presetQty ?? 1, framing: params.get("framing") === "1" ? "yes" : "no", from: fromPath || "direct",
  });
}

const waiting = readDraft();
if (waiting) {
  const n = waiting.items.length;
  $("[data-resume-text]").textContent = `You have an unfinished order with ${n === 1 ? "1 image" : `${n} images`}.`;
  $("[data-resume]").hidden = false;
} else {
  draftLoaded = true;
}
function dismissDraft() {
  if (draftLoaded) return;
  try { localStorage.removeItem(DRAFT_KEY); } catch {}
  $("[data-resume]").hidden = true;
  draftLoaded = true;
  exploringOverDraft = false;
}
$("[data-resume-new]").addEventListener("click", dismissDraft);
$("[data-resume-go]").addEventListener("click", async () => {
  const d = waiting!;
  const btn = $<HTMLButtonElement>("[data-resume-go]");
  btn.disabled = true;
  btn.textContent = "Restoring…";
  for (const it of items.filter((x) => x.sample)) items.splice(items.indexOf(it), 1);
  if (cur?.sample) cur = null;
  exploringOverDraft = false;
  let urls: Record<string, string | null> = {};
  try {
    const res = await fetch("/api/canvas-order/draft-preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ items: d.items.map((x) => ({ filePath: x.filePath, previewPath: x.previewPath })) }),
    });
    if (res.ok) urls = (await res.json()).urls ?? {};
  } catch {}
  let missing = 0;
  for (const x of d.items) {
    const url = urls[x.previewPath];
    if (!url) { missing++; continue; }
    let blobUrl = "";
    try { blobUrl = URL.createObjectURL(await (await fetch(url)).blob()); } catch { missing++; continue; }
    const img = new Image();
    const it: Item = {
      file: new File([], x.fileName, { type: "image/jpeg" }), pxW: x.pxW, pxH: x.pxH,
      upload: { filePath: x.filePath, previewPath: x.previewPath }, uploadDone: true, progress: 1, error: "",
      previewUrl: blobUrl, previewImg: img, state: x.state, bytes: x.bytes, uploadedAt: x.uploadedAt,
    };
    img.onload = () => { if (it === cur) renderPreview(config()); };
    img.src = blobUrl;
    items.push(it);
  }
  $("[data-resume]").hidden = true;
  draftLoaded = true;
  if (d.speed) check("speed", d.speed);
  if (d.delivery) check("delivery", d.delivery);
  if (d.framing === "yes") { check("framing", "yes"); framingWasOn = true; }
  if (d.framingPrefs) for (const k of ["frame", "mat", "glazing"]) if (d.framingPrefs[k]) check(`framing_${k}`, d.framingPrefs[k]!);
  if (items.length) {
    showItem(items[items.length - 1]!);
    track("draft resumed", { images: items.length });
  } else showUpload();
  if (missing) {
    showFileError(
      missing === d.items.length
        ? "Sorry, your saved images are no longer available (uploads are kept for 7 days). Please upload them again."
        : `${missing === 1 ? "One of your saved images is" : `${missing} of your saved images are`} no longer available and ${missing === 1 ? "was" : "were"} removed from the order.`,
    );
  }
  saveDraft();
});

/* ---------- live total: dock and mobile bar ---------- */

const mq = window.matchMedia("(max-width: 979px)");
function syncMobileBar() {
  const show = mq.matches && items.length > 0 && !summaryInView && !typing;
  $("[data-mbar]").hidden = !show;
  document.body.classList.toggle("co-has-mbar", show);
}
new IntersectionObserver((entries) => {
  summaryInView = entries.some((e) => e.isIntersecting);
  syncMobileBar();
}).observe($("[data-summary]"));
mq.addEventListener("change", syncMobileBar);
form.addEventListener("focusin", (e) => {
  if ((e.target as HTMLElement).matches("input:not([type=radio]):not([type=checkbox]):not([type=file]), textarea")) {
    typing = true;
    syncMobileBar();
  }
});
form.addEventListener("focusout", () => {
  typing = false;
  setTimeout(syncMobileBar, 150);
});
form.addEventListener("click", (e) => {
  if (!(e.target as HTMLElement).closest("[data-go-checkout]")) return;
  if (items.some((it) => it.sample)) {
    replacing = cur;
    fileInput.value = "";
    fileInput.click();
    return;
  }
  const target = payBtn.disabled ? $("[data-order-steps]") : form.querySelector<HTMLElement>('input[name="name"]')!.closest("section")!;
  target.scrollIntoView({ behavior: "smooth", block: "start" });
});

// Choices, for the funnel (no personal details).
form.addEventListener("change", (e) => {
  const t = e.target as HTMLInputElement;
  if (t.name === "paper") track("paper selected", { paper: t.value });
  else if (t.name === "border") track("border selected", { border: t.value });
  else if (t.matches("[data-bottom-on]")) track("bottom border", { value: t.checked ? "yes" : "no" });
  else if (t.name === "delivery") track("delivery selected", { delivery: t.value });
  else if (t.name === "speed") track("speed selected", { speed: t.value });
  else if (t.name === "proof" && t.checked) track("proof requested");
  else if (t.name === "framing" && t.value === "yes" && t.checked) track("framing quote requested");
  else if (t.name === "framing" && t.value === "no" && t.checked && framingWasOn) track("framing quote deselected");
  else if (t.name.startsWith("framing_") && t.type === "radio") track("framing preferences configured", { question: t.name.slice(8), value: t.value });
  if (t.name === "framing") framingWasOn = t.value === "yes" && t.checked;
  else if (t.name === "sizemode") track("size mode selected", { mode: t.value });
  else if (t.name === "sheet") track("paper size selected", { sheet: t.value });
  else if (t.matches("[data-w], [data-h]")) track("size selected", { size: `${wIn.value}x${hIn.value}` });
});
sizesEl.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-size]");
  if (b) track("size selected", { size: b.dataset.size! });
});

/* ---------- pay ---------- */

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  payError.hidden = true;
  saveState();
  if (!form.reportValidity() || !items.length || !items.every((it) => it.upload)) return;
  const fd = new FormData(form);
  const lines = items.map(lineOf);
  payBtn.disabled = true;
  const label = payBtn.textContent;
  payBtn.textContent = "Opening secure payment…";
  track("checkout started", {
    images: lines.length,
    value: Math.round(Number(($("[data-total]").textContent || "").replace(/[^\d.]/g, "")) || 0),
    border: lines.some((l) => l.cfg.borderCm > 0) ? "yes" : "no",
    bottom_border: lines.some((l) => hasDeeperBottom(l.cfg)) ? "yes" : "no",
    sizing: lines.some((l) => l.cfg.sheet) ? "standard" : "fit",
    framing: radio("framing") === "yes" ? "yes" : "no",
    speed: radio("speed") || "standard",
  });
  try {
    const res = await fetch("/api/paper-order/checkout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: lines.map((l) => ({
          widthCm: l.cfg.widthCm,
          heightCm: l.cfg.heightCm,
          borderCm: l.cfg.borderCm,
          bottomCm: l.cfg.bottomCm ?? null,
          quantity: l.cfg.quantity,
          sizeMode: l.cfg.sheet ? "standard" : "fit",
          sheetName: l.cfg.sheet?.name ?? null,
          orientation: l.cfg.sheet?.orientation ?? null,
          ...l.it.upload,
          fileName: l.it.file.name,
          pxW: l.it.pxW,
          pxH: l.it.pxH,
          paperSlug: l.paper.id,
          framingPrefs: radio("framing") === "yes" ? l.fr : null,
        })),
        delivery: radio("delivery") || "self",
        speed: radio("speed") || "standard",
        proof: $<HTMLInputElement>("[data-proof]").checked,
        framingQuote: radio("framing") === "yes",
        framingNotes: radio("framing") === "yes" ? String(fd.get("framing_notes") ?? "") : "",
        name: fd.get("name"),
        email: fd.get("email"),
        phone: fd.get("phone"),
        notes: fd.get("notes"),
        turnstile: fd.get("cf-turnstile-response") ?? "",
      }),
    });
    const j = await res.json();
    if (!res.ok || !j.url) throw new Error(j.error || "Something went wrong. Please try again.");
    window.location.href = j.url;
  } catch (err) {
    payError.textContent = err instanceof Error ? err.message : String(err);
    payError.hidden = false;
    payBtn.disabled = false;
    payBtn.textContent = label;
    (window as unknown as { turnstile?: { reset: () => void } }).turnstile?.reset();
  }
});

if (params.get("sample") === "1" && !items.length) startSample();
