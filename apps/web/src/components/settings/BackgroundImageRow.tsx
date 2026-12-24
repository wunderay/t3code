import { useGT } from "gt-react";
import { ImageIcon, SlidersHorizontalIcon, Undo2Icon } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";

import {
  backgroundImageTheme,
  backgroundLayer,
  backgroundLayouts,
  backgroundOptions,
  backgroundRanges,
  dataUrlToBlob,
  getBackgroundImage,
  readBackgroundImage,
  removeBackgroundImage,
  saveBackgroundImage,
  subscribeToBackgroundImage,
  withoutAlpha,
  type BackgroundImage,
  type BackgroundOptions,
} from "../../backgroundImage";
import type { ThemeAppearance } from "../../themePalette";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function subscribeViewport(listener: () => void) {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

function PictureEditor({
  image,
  appearance,
  onCancel,
  onApply,
}: {
  image: BackgroundImage;
  appearance: ThemeAppearance;
  onCancel: () => void;
  onApply: (image: BackgroundImage) => void;
}) {
  const gt = useGT();
  const [options, setOptions] = useState(() => backgroundOptions(image.options));
  const [ratio, setRatio] = useState(image.ratio);
  const previewRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the preview blob URL alive only while its picture is mounted.
  useLayoutEffect(() => {
    const url = URL.createObjectURL(dataUrlToBlob(image.image));
    previewRef.current?.style.setProperty("--app-background-image", `url("${url}")`);
    return () => URL.revokeObjectURL(url);
  }, [image.image]);
  const [showInterface, setShowInterface] = useState(true);
  const viewportWidth = useSyncExternalStore(subscribeViewport, () => window.innerWidth);
  const viewport =
    viewportWidth / useSyncExternalStore(subscribeViewport, () => window.innerHeight);
  const drag = useRef<{
    left: number;
    top: number;
    dx: number;
    dy: number;
    x: number;
    y: number;
  } | null>(null);
  const update = (patch: Partial<BackgroundOptions>) => setOptions({ ...options, ...patch });
  const { colors, limit } = backgroundImageTheme(image.palette, appearance, options);
  const layouts = { cover: gt`Fill`, contain: gt`Fit`, stretch: gt`Stretch`, tile: gt`Tile` };
  const labels = {
    zoom: gt`Zoom`,
    x: gt`Horizontal`,
    y: gt`Vertical`,
    opacity: gt`Opacity`,
    blur: gt`Blur`,
    brightness: gt`Brightness`,
    contrast: gt`Contrast`,
    saturation: gt`Saturation`,
    tint: gt`Tint`,
  };
  const looks = [
    {
      tint: 0,
      name: gt`Original`,
      blur: 0,
      brightness: 100,
      saturation: 100,
      contrast: 100,
      opacity: 100,
    },
    {
      tint: 0,
      name: gt`Soft`,
      blur: 12,
      brightness: 100,
      saturation: 85,
      contrast: 90,
      opacity: 80,
    },
    {
      tint: 0,
      name: gt`Vivid`,
      blur: 0,
      brightness: 105,
      saturation: 150,
      contrast: 115,
      opacity: 100,
    },
    {
      tint: 0,
      name: gt`Mono`,
      blur: 0,
      brightness: 100,
      saturation: 0,
      contrast: 110,
      opacity: 100,
    },
  ];
  const slider = (key: keyof typeof backgroundRanges) => {
    const [min, max, fallback] = backgroundRanges[key];
    const progress = (options[key] - min) / (max - min);
    return (
      <div key={key} className="flex items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center gap-2">
          <span className="w-20 break-words">{labels[key]}</span>
          <input
            type="range"
            className="settings-slider min-w-0 flex-1"
            aria-label={labels[key]}
            min={min}
            max={max}
            value={options[key]}
            style={
              {
                "--settings-slider-progress": `${progress * 100}%`,
                "--settings-slider-fill-offset": `${0.5 - progress}rem`,
              } as CSSProperties
            }
            onChange={(event) => update({ [key]: event.currentTarget.valueAsNumber })}
          />
          <span className="w-11 text-right font-mono tabular-nums">
            {options[key]}
            {key === "blur" ? "px" : "%"}
          </span>
        </label>
        <span className="w-5">
          {options[key] !== fallback && (
            <Button
              variant="ghost-muted"
              size="icon-micro"
              aria-label={gt`Reset ${{ setting: labels[key] }}`}
              onClick={() => update({ [key]: fallback })}
            >
              <Undo2Icon />
            </Button>
          )}
        </span>
      </div>
    );
  };
  return (
    <div
      className="my-3 space-y-4 rounded-xl border bg-card p-3 text-xs text-card-foreground"
      ref={previewRef}
    >
      <div className="grid items-start gap-4 @min-[36rem]/settings-row:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <div className="flex min-h-44 items-center justify-center overflow-hidden rounded-lg bg-muted">
            <div
              className="relative w-full touch-none overflow-hidden select-none cursor-grab active:cursor-grabbing [container-type:size]"
              style={{
                aspectRatio: viewport,
                maxWidth: 270 * viewport,
                backgroundColor: withoutAlpha(colors.canvas),
              }}
              onPointerDown={(event) => {
                if (!event.isPrimary || event.button !== 0 || !ratio) return;
                const el = event.currentTarget;
                el.setPointerCapture(event.pointerId);
                const { width, height } = el.getBoundingClientRect();
                const { layout, zoom, x, y } = options;
                const base =
                  layout === "cover"
                    ? Math.max(width, height * ratio)
                    : Math.min(width, height * ratio);
                const w =
                  ((layout === "tile" ? width / 4 : layout === "stretch" ? width : base) * zoom) /
                  100;
                const h = layout === "stretch" ? (height * zoom) / 100 : w / ratio;
                drag.current = {
                  left: event.clientX,
                  top: event.clientY,
                  dx: layout === "tile" ? w : width - w,
                  dy: layout === "tile" ? h : height - h,
                  x,
                  y,
                };
              }}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
              onPointerMove={(event) => {
                const start = drag.current;
                if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const move = (initial: number, distance: number, space: number) =>
                  Math.abs(space) < 1
                    ? initial
                    : Math.max(0, Math.min(100, Math.round(initial + (distance * 100) / space)));
                update({
                  x: move(start.x, event.clientX - start.left, start.dx),
                  y: move(start.y, event.clientY - start.top, start.dy),
                });
              }}
            >
              {!ratio && (
                <img
                  className="hidden"
                  alt=""
                  src={image.image}
                  onLoad={({ currentTarget }) =>
                    setRatio(currentTarget.naturalWidth / currentTarget.naturalHeight)
                  }
                />
              )}
              <div
                className="absolute inset-0"
                style={{
                  ...backgroundLayer(options, ratio, viewportWidth, limit),
                }}
              />
              {showInterface && (
                <div className="absolute inset-0 flex text-3xs @3xs:text-xs">
                  <div
                    className="w-1/4 space-y-1 p-1 @3xs:space-y-2 @3xs:p-3"
                    style={{ backgroundColor: colors.sidebar }}
                  >
                    {[80, 55, 70, 45].map((width) => (
                      <div
                        key={width}
                        className="h-1 rounded-full opacity-50"
                        style={{ width: `${width}%`, backgroundColor: colors.sidebarForeground }}
                      />
                    ))}
                  </div>
                  <div
                    className="flex min-w-0 flex-1 flex-col justify-center gap-2 p-1 @3xs:p-4"
                    style={{ backgroundColor: colors.canvas, color: colors.text }}
                  >
                    <span className="font-semibold">{gt`New thread`}</span>
                    <div
                      className="flex items-center justify-between gap-1 rounded-lg border p-1 @3xs:p-2"
                      style={{
                        backgroundColor: withoutAlpha(colors.canvas),
                        color: colors.textMuted,
                      }}
                    >
                      <span className="truncate">{gt`Ask anything`}</span>
                      <span
                        className="size-1.5 @3xs:size-3 shrink-0 rounded-full"
                        style={{ backgroundColor: colors.accent }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-muted-foreground">{gt`Drag to reposition`}</span>
            <Button size="xs" variant="ghost" onClick={() => setShowInterface(!showInterface)}>
              {showInterface ? gt`Photo only` : gt`Show interface`}
            </Button>
          </div>
          <div className="flex flex-wrap gap-1">
            {backgroundLayouts.map((layout) => (
              <Button
                key={layout}
                size="xs"
                variant={options.layout === layout ? "default" : "outline"}
                aria-pressed={options.layout === layout}
                onClick={() => update({ layout })}
              >
                {layouts[layout]}
              </Button>
            ))}
            <Button
              size="xs"
              variant={options.mirrored ? "secondary" : "ghost"}
              aria-pressed={options.mirrored}
              onClick={() => update({ mirrored: !options.mirrored })}
            >{gt`Mirror`}</Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => update({ x: 50, y: 50 })}
            >{gt`Center`}</Button>
          </div>
          {slider("zoom")}
          {slider("x")}
          {slider("y")}
        </div>
        <div className="min-w-0 space-y-2">
          <div className="grid grid-cols-4 gap-2">
            {looks.map(({ name, ...look }) => {
              const active = Object.entries(look).every(
                ([key, value]) => options[key as keyof typeof look] === value,
              );
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={active}
                  className="group grid cursor-pointer gap-1 rounded-md text-muted-foreground hover:text-foreground aria-pressed:font-medium aria-pressed:text-primary"
                  onClick={() => update(look)}
                >
                  <span className="overflow-hidden rounded-md bg-muted border-2 border-transparent group-aria-pressed:border-primary">
                    <span
                      className="block h-10 bg-cover bg-center [background-image:var(--app-background-image)]"
                      style={{
                        filter: backgroundLayer({ ...options, ...look, blur: look.blur / 5 }, ratio)
                          .filter,
                        opacity: look.opacity / 100,
                      }}
                    />
                  </span>
                  {name}
                </button>
              );
            })}
          </div>
          {slider("opacity")}
          {slider("blur")}
          {slider("brightness")}
          {slider("contrast")}
          {slider("saturation")}
          {slider("tint")}
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2">
              {gt`Tint`}
              <input
                className="h-6 w-9 cursor-pointer"
                type="color"
                value={options.tintColor}
                onChange={(event) =>
                  update({ tintColor: event.currentTarget.value, tint: options.tint || 25 })
                }
              />
            </label>

            <label className="flex items-center gap-2">
              {gt`Accent`}
              <input
                className="h-6 w-9 cursor-pointer"
                type="color"
                value={options.accent ?? image.palette.accent}
                onChange={(event) => update({ accent: event.currentTarget.value })}
              />
            </label>
            <Button
              size="xs"
              variant="ghost"
              disabled={!options.accent}
              onClick={() => update({ accent: null })}
            >{gt`Use photo color`}</Button>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
        <div className="mr-auto">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => setOptions(backgroundOptions())}
          >{gt`Reset all`}</Button>
        </div>
        <Button size="xs" variant="outline" onClick={onCancel}>{gt`Cancel`}</Button>
        <Button
          size="xs"
          disabled={!ratio}
          onClick={() => onApply({ ...image, ...(ratio ? { ratio } : {}), options })}
        >{gt`Apply`}</Button>
      </div>
    </div>
  );
}

export function BackgroundImageRow({ appearance }: { appearance: ThemeAppearance }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const saved = useSyncExternalStore(subscribeToBackgroundImage, getBackgroundImage, () => null);
  const [draft, setDraft] = useState<{
    source: BackgroundImage | null;
    image: BackgroundImage;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isSaving, setIsSaving] = useState(false);
  const notifyFailure = (cause: unknown) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Couldn’t set the background image`,
        description: cause instanceof Error ? cause.message : gt`Try another image.`,
      }),
    );
  const editing = draft?.source === saved;
  if (draft && !editing) setDraft(null);
  const choose = (file: File | undefined) => {
    if (!file || editing || isSaving) return;
    setIsSaving(true);
    readBackgroundImage(file)
      .then((image) => {
        if (image) setDraft({ source: saved, image });
      })
      .catch(notifyFailure)
      .finally(() => setIsSaving(false));
  };
  return (
    <SettingsRow
      {...searchableSetting("background-image")}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = editing || isSaving ? "none" : "copy";
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
        choose(event.dataTransfer.files[0]);
      }}
      description={gt`Choose a photo on this device. The app adjusts text contrast to keep it readable.`}
      control={
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={fileInputRef}
            accept="image/*"
            aria-label={gt`Background image file`}
            className="hidden"
            type="file"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              choose(file);
            }}
          />
          {!editing && (
            <>
              {saved && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={isSaving}
                  onClick={() => setDraft({ source: saved, image: saved })}
                >
                  <SlidersHorizontalIcon />
                  {gt`Customize`}
                </Button>
              )}
              <Button
                disabled={isSaving}
                size="xs"
                variant="outline"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImageIcon />
                {isSaving ? gt`Reading…` : saved ? gt`Replace image` : gt`Choose image`}
              </Button>
              {saved && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    try {
                      removeBackgroundImage();
                    } catch (cause) {
                      notifyFailure(cause);
                    }
                  }}
                >{gt`Remove`}</Button>
              )}
            </>
          )}
        </div>
      }
    >
      {editing && (
        <PictureEditor
          image={draft.image}
          appearance={appearance}
          onCancel={() => setDraft(null)}
          onApply={(image) => {
            saveBackgroundImage(image, draft.source)
              .then(() => setDraft(null))
              .catch(notifyFailure);
          }}
        />
      )}
    </SettingsRow>
  );
}
