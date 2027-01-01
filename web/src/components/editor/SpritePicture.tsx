'use client';

import { useId, useRef } from 'react';
import { ImageOff, Pencil, Upload } from 'lucide-react';
import { useEditorStore } from '@/stores/editorStore';
import { BUILTIN_SPRITES, builtinSpriteId } from '@/lib/sprite/builtinSprites';
import { builtinPictureUrl } from '@/lib/sprite/builtinSpritePictures';
import { uploadedPicture } from '@/lib/sprite/uploadedPictures';

interface Picture {
  /** `null` is a sprite without a picture. */
  id: string | null;
  label: string;
  url?: string | undefined;
}

const PLAIN: Picture = { id: null, label: 'None (plain square)' };
const BUILTIN: readonly Picture[] = BUILTIN_SPRITES.map(({ name, label }) => ({ id: builtinSpriteId(name), label, url: builtinPictureUrl(name) }));

/** Grey squares, as behind the transparent parts of a picture in a drawing program. */
const CHECKERBOARD = { backgroundImage: 'repeating-conic-gradient(#606060 0% 25%, #404040 0% 50%)', backgroundSize: '8px 8px' };

function Drawn({ picture, className }: { picture: Picture; className: string }) {
  if (picture.id === null) return <span className={`${className} block bg-white`} />;
  if (picture.url === undefined) {
    return <span className={`${className} flex items-center justify-center bg-zinc-800 text-zinc-400`}><ImageOff size={14} aria-hidden="true" /></span>;
  }
  return (
    <span className={`${className} block`} style={CHECKERBOARD}>
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URL, which next/image does not take */}
      <img src={picture.url} alt="" className="h-full w-full object-contain" style={{ imageRendering: 'pixelated' }} />
    </span>
  );
}

/**
 * The one choice of a picture for a sprite: none, one that ships with the engine, one of the
 * author's, or a new one that is uploaded or drawn.
 */
export function SpritePicture({ value, onChange, onUpload, onDraw }: {
  value: string | null;
  onChange: (assetId: string | null) => void;
  onUpload: (files: FileList | null) => void;
  onDraw: () => void;
}) {
  const baseId = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const own: Picture[] = Object.values(assetRegistry)
    .filter(({ kind }) => kind === 'texture')
    .map(({ id, name }) => ({ id, label: name, url: uploadedPicture(id) }));
  const all = [PLAIN, ...BUILTIN, ...own];
  const chosen = all.find(({ id }) => id === value) ?? { id: value, label: 'A picture that is not in this scene' };

  const button = 'flex flex-1 items-center justify-center gap-1 rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-500 hover:text-zinc-100';
  return (
    <div className="space-y-2">
      <span id={`${baseId}-label`} className="text-xs text-zinc-400">Picture</span>
      <div className="flex items-center gap-2" data-testid="chosen-picture">
        <Drawn picture={chosen} className="h-12 w-12 shrink-0 overflow-hidden rounded border border-zinc-700" />
        <span className="min-w-0 break-words text-xs text-zinc-300">{chosen.label}</span>
      </div>

      <div role="radiogroup" aria-labelledby={`${baseId}-label`} className="grid max-h-40 grid-cols-6 gap-1 overflow-y-auto p-0.5">
        {all.map((picture) => (
          <label key={picture.id ?? ''} title={picture.label} className="relative block aspect-square cursor-pointer">
            <input
              type="radio"
              name={`${baseId}-picture`}
              aria-label={picture.label}
              checked={picture.id === value}
              onChange={() => onChange(picture.id)}
              className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
            <Drawn
              picture={picture}
              className="pointer-events-none h-full w-full overflow-hidden rounded border border-zinc-700 peer-checked:border-blue-500 peer-checked:ring-1 peer-checked:ring-blue-500 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-blue-400"
            />
          </label>
        ))}
      </div>

      <div className="flex gap-2">
        <button type="button" onClick={() => fileRef.current?.click()} className={button}>
          <Upload size={12} aria-hidden="true" />
          <span>Upload picture</span>
        </button>
        <button type="button" onClick={onDraw} className={button}>
          <Pencil size={12} aria-hidden="true" />
          <span>Draw pixel art</span>
        </button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".png,.jpg,.jpeg"
        aria-label="Picture file"
        className="hidden"
        onChange={(e) => {
          onUpload(e.target.files);
          // The same file again is a change too.
          e.target.value = '';
        }}
      />
    </div>
  );
}
