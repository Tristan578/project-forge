'use client';

import { useState } from 'react';
import { X } from 'lucide-react';
import { toast } from 'sonner';
import { audioManager, type MusicSegment } from '@/lib/audio/audioManager';
import { useEditorStore } from '@/stores/editorStore';

const FIELD = 'min-w-0 flex-1 px-2 py-1 bg-zinc-800 border border-zinc-600 rounded text-xs text-zinc-200';

/** The segments of the music, like calm and combat: define them, and change between them (#10679). */
export function MusicSegments({ trackId }: { trackId: string }) {
  const segments = useEditorStore((s) => s.musicSegments);
  const current = useEditorStore((s) => s.currentMusicSegment);
  const assetRegistry = useEditorStore((s) => s.assetRegistry);
  const [name, setName] = useState('');
  const [assetId, setAssetId] = useState('');
  const [seconds, setSeconds] = useState(1);
  const sounds = Object.values(assetRegistry).filter(({ kind }) => kind === 'audio');

  const define = (next: MusicSegment[]) => {
    const { adaptiveMusicIntensity, setAdaptiveMusicIntensity, setMusicSegments } = useEditorStore.getState();
    const playing = next.find((segment) => segment.name === current) ?? next[0];
    if (playing) {
      // At intensity 0 a segment is silent, and the first one is there to be heard.
      const initialIntensity = segments.length > 0 ? adaptiveMusicIntensity : 1;
      const [, , options] = audioManager.getAdaptiveMusic(trackId) ?? [];
      audioManager.setAdaptiveMusic(trackId, playing.stems, { ...options, initialIntensity, segments: next, segment: playing.name });
      setAdaptiveMusicIntensity(initialIntensity);
    } else {
      audioManager.stopAdaptiveMusic(trackId);
    }
    setMusicSegments(next, playing?.name ?? '');
  };

  const add = () => {
    const newName = name.trim();
    if (segments.some((segment) => segment.name === newName)) {
      toast.error(`There is already a segment "${newName}".`);
      return;
    }
    define([...segments, { name: newName, stems: [{ name: 'music', assetId }] }]);
    setName('');
  };

  const changeTo = (segment: string) => {
    const error = audioManager.transitionMusic(trackId, segment, seconds * 1000);
    if (error) toast.error(error);
    else useEditorStore.getState().setCurrentMusicSegment(segment);
  };

  return (
    <div className="space-y-2">
      <h4 className="text-xs font-semibold text-zinc-400">Segments</h4>
      {segments.map((segment) => (
        <div key={segment.name} className="flex items-center gap-2">
          <button
            onClick={() => changeTo(segment.name)}
            aria-pressed={segment.name === current}
            title={segment.stems.map((stem) => assetRegistry[stem.assetId]?.name ?? stem.assetId).join(', ')}
            className={`min-w-0 flex-1 truncate px-2 py-1.5 rounded text-xs transition-colors ${
              segment.name === current ? 'bg-blue-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            {segment.name}
          </button>
          <button
            onClick={() => define(segments.filter((other) => other !== segment))}
            aria-label={`Remove segment ${segment.name}`}
            className="p-1.5 hover:bg-zinc-700 rounded transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
      {segments.length > 1 && (
        <label className="flex items-center gap-2 text-xs text-zinc-400">
          Crossfade (seconds)
          <input
            type="number" min="0" max="60" step="0.5" value={seconds}
            onChange={(e) => setSeconds(Math.min(60, Math.max(0, Number(e.target.value))))}
            className={FIELD}
          />
        </label>
      )}
      {sounds.length === 0 ? (
        <p className="text-xs text-zinc-400">Import a sound in the Asset Panel to add a segment, like calm or combat.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, like combat" aria-label="Segment name" className={FIELD} />
          <select value={assetId} onChange={(e) => setAssetId(e.target.value)} aria-label="Segment sound" className={FIELD}>
            <option value="">Choose a sound</option>
            {sounds.map((sound) => <option key={sound.id} value={sound.id}>{sound.name}</option>)}
          </select>
          <button
            onClick={add}
            disabled={!name.trim() || !assetId}
            className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded text-xs text-white transition-colors"
          >
            Add segment
          </button>
        </div>
      )}
    </div>
  );
}
