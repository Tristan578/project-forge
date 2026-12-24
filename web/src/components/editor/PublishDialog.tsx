'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button, Dialog, InlineAlert, Input, Textarea } from '@spawnforge/ui';
import { X } from 'lucide-react';
import { cleanLink, isValidLink, linkFromTitle, MAX_LINK_LENGTH } from '@/lib/publishing/gameLink';
import { publishProject, type PublishOutcome } from '@/lib/publishing/publishProject';
import { useEditorStore } from '@/stores/editorStore';
import { usePublishStore, type LinkCheck } from '@/stores/publishStore';
import { useSaveConflictStore } from '@/stores/saveConflictStore';

const MAX_TAGS = 5;
/** How long to wait after the last key before the server is asked about a link. */
const LINK_CHECK_DELAY_MS = 300;

const LABEL = 'mb-1 block text-xs text-[var(--sf-text-secondary)]';
const HELP = 'mt-1 text-xs text-[var(--sf-text-secondary)]';

/** Mounted while it is open, so that it starts anew each time. */
export function PublishDialog({ onClose }: { onClose: () => void }) {
  const projectId = useEditorStore((s) => s.projectId);
  if (projectId === null) {
    return (
      <Dialog open onClose={onClose} title="Publish your game" actions={<Button variant="ghost" onClick={onClose}>Close</Button>}>
        <div className="space-y-3 text-sm">
          <p>To get a link that you can share, this game has to be a project in the cloud. You need an account for that.</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li>Close this and save the game as a file with Ctrl+S.</li>
            <li><a href="/dashboard" target="_blank" rel="noreferrer" className="text-[var(--sf-accent)] underline">Go to your projects</a>, sign in if you are asked, and create one.</li>
            <li>Open the file in it, and choose Publish.</li>
          </ol>
        </div>
      </Dialog>
    );
  }
  return <PublishForm key={projectId} projectId={projectId} onClose={onClose} />;
}

function PublishForm({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const formId = useId();
  const startId = useId();
  const titleId = useId();
  const linkId = useId();
  const descriptionId = useId();
  const tagsId = useId();
  const scenes = useEditorStore((s) => s.scenes);
  const activeSceneId = useEditorStore((s) => s.activeSceneId);
  const fetchPublications = usePublishStore((s) => s.fetchPublications);
  const checkSlug = usePublishStore((s) => s.checkSlug);

  const [title, setTitle] = useState(() => {
    const { projectName, sceneName } = useEditorStore.getState();
    const name = projectName ?? sceneName;
    return name === 'Untitled' ? '' : name;
  });
  /** `null` until the author types one: then it goes with the title. */
  const [typedLink, setTypedLink] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  // Only a choice until the game is published: closing the dialog changes nothing in the project.
  const [chosenSceneId, setChosenSceneId] = useState<string | null>(null);
  const [check, setCheck] = useState<{ link: string; result: LinkCheck } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState<'saving' | 'publishing' | null>(null);
  const [outcome, setOutcome] = useState<PublishOutcome | null>(null);
  const isTouched = useRef(false);
  const isAsked = useSaveConflictStore((s) => s.conflict !== null);

  // A game that is published already is published again under its link.
  useEffect(() => {
    let isGone = false;
    void fetchPublications().then(() => {
      const game = usePublishStore.getState().publications.find((publication) => publication.projectId === projectId && publication.status !== 'unpublished');
      if (isGone || isTouched.current || !game) return;
      setTitle(game.title);
      setTypedLink(game.slug);
      setDescription(game.description ?? '');
      setTags(game.tags ?? []);
    });
    return () => { isGone = true; };
  }, [fetchPublications, projectId]);

  const wanted = typedLink ?? linkFromTitle(title);
  const isWantedValid = isValidLink(wanted);
  useEffect(() => {
    if (!isWantedValid) return;
    let isGone = false;
    const timer = setTimeout(() => {
      void checkSlug(wanted, projectId).then((result) => { if (!isGone) setCheck({ link: wanted, result }); });
    }, LINK_CHECK_DELAY_MS);
    return () => {
      isGone = true;
      clearTimeout(timer);
    };
  }, [checkSlug, wanted, isWantedValid, projectId, attempt]);

  const result = isWantedValid && check?.link === wanted ? check.result : null;
  const suggestion = result?.status === 'taken' ? result.suggestion : null;
  // Nobody has chosen the link that comes from the title, so a free one takes its place.
  const link = typedLink === null && suggestion !== null ? suggestion : wanted;
  const isTaken = result?.status === 'taken' && link === wanted;
  const address = result && 'address' in result && result.address !== '' ? `${window.location.origin}${result.address.replace(/[^/]*$/, link)}` : null;
  const canPublish = step === null && title.trim() !== '' && result !== null && !isTaken && 'address' in result;

  const start = scenes.length > 1 ? scenes.find((scene) => scene.id === chosenSceneId) ?? scenes.find(({ isStartScene }) => isStartScene) : undefined;
  const open = scenes.find((scene) => scene.id === activeSceneId);
  const isOtherOpen = start !== undefined && start.id !== activeSceneId;

  const change = (action: () => void) => {
    isTouched.current = true;
    setOutcome(null);
    action();
  };
  const addTag = () => {
    const tag = tagInput.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    if (tag !== '' && tags.length < MAX_TAGS && !tags.includes(tag)) change(() => setTags([...tags, tag]));
    setTagInput('');
  };
  const publish = async (event: FormEvent) => {
    event.preventDefault();
    if (!canPublish) return;
    setOutcome(null);
    const next = await publishProject({ title: title.trim(), slug: link, description, tags, sceneId: start?.id }, setStep);
    setStep(null);
    setOutcome(next);
    // Someone else can have taken the link, or the author can have signed out.
    if (next.status === 'stopped') setAttempt((n) => n + 1);
  };

  if (outcome?.status === 'published') return <Published outcome={outcome} title={title} onClose={onClose} />;

  const linkHelp = (
    <>
      <span aria-live="polite">
        {!isWantedValid ? '3 to 50 lowercase letters, numbers and hyphens, with a letter or number at both ends.'
          : result === null ? 'Checking the link…'
            : result.status === 'signed_out' ? 'You are signed out.'
              : result.status === 'unknown' ? 'The link could not be checked. Look at your connection.'
                : isTaken ? 'You have another game with this link.'
                  : result.status === 'this_game' ? 'This replaces the version that people play now, under the same link.'
                    : ''}
      </span>
      {address !== null && !isTaken && <span className="block break-all">{address}</span>}
      {isTaken && suggestion !== null && (
        <Button type="button" size="sm" variant="ghost" onClick={() => change(() => setTypedLink(suggestion))}>Use {suggestion}</Button>
      )}
      {result?.status === 'signed_out' && (
        <> <a href="/sign-in" target="_blank" rel="noreferrer" className="text-[var(--sf-accent)] underline">Sign in in another tab</a>, then check again.</>
      )}
      {(result?.status === 'signed_out' || result?.status === 'unknown') && (
        <Button type="button" size="sm" variant="ghost" onClick={() => { setCheck(null); setAttempt((n) => n + 1); }}>Check again</Button>
      )}
    </>
  );

  return (
    <Dialog
      // The question about a newer version takes its place.
      open={!isAsked}
      // The save and the publication go on, and nobody would see how they end.
      onClose={step === null ? onClose : () => {}}
      title="Publish your game"
      actions={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={step !== null}>Cancel</Button>
          <Button type="submit" form={formId} disabled={!canPublish}>
            {step === 'saving' ? 'Saving…' : step === 'publishing' ? 'Publishing…' : 'Publish'}
          </Button>
        </>
      )}
    >
      <form id={formId} onSubmit={(event) => { void publish(event); }} className="space-y-4 text-sm">
        <p>Your project is saved first, so the game is what you see now. Anyone with the link can play it.</p>
        <span role="status" className="sr-only">{step === 'saving' ? 'Saving the project' : step === 'publishing' ? 'Publishing the game' : ''}</span>
        {start && (
          <div>
            <label htmlFor={startId} className={LABEL}>Start scene</label>
            <select
              id={startId}
              value={start.id}
              disabled={step !== null}
              onChange={(event) => { const { value } = event.target; change(() => setChosenSceneId(value)); }}
              aria-describedby={`${startId}-help`}
              className="h-9 w-full rounded-[var(--sf-radius-md)] border border-[var(--sf-border-strong)] bg-[var(--sf-bg-app)] px-3 text-sm text-[var(--sf-text)]"
            >
              {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
            </select>
            <div id={`${startId}-help`} className={HELP}>
              The game is this one scene. Publishing makes it the start scene of the project.
              {isOtherOpen && (
                <strong className="mt-1 block text-[var(--sf-text)]">
                  You have &quot;{open?.name ?? 'another scene'}&quot; open, but &quot;{start.name}&quot; is what people will play. The game keeps the picture it has of that scene, or gets none.
                  For a new picture, open that scene first.
                </strong>
              )}
            </div>
          </div>
        )}
        <div>
          <label htmlFor={titleId} className={LABEL}>Title</label>
          <Input id={titleId} value={title} maxLength={200} disabled={step !== null} placeholder="My Awesome Game"
            onChange={(event) => { const { value } = event.target; change(() => setTitle(value)); }} />
        </div>
        <div>
          <label htmlFor={linkId} className={LABEL}>Link</label>
          <Input id={linkId} value={link} maxLength={MAX_LINK_LENGTH} disabled={step !== null} error={!isWantedValid || isTaken} aria-describedby={`${linkId}-help`}
            autoCapitalize="none" spellCheck={false}
            onChange={(event) => { const { value } = event.target; change(() => setTypedLink(cleanLink(value))); }} />
          <div id={`${linkId}-help`} className={HELP}>{linkHelp}</div>
        </div>
        <div>
          <label htmlFor={descriptionId} className={LABEL}>Description (optional)</label>
          <Textarea id={descriptionId} value={description} maxLength={5000} rows={2} disabled={step !== null}
            onChange={(event) => { const { value } = event.target; change(() => setDescription(value)); }} />
        </div>
        <div>
          <label htmlFor={tagsId} className={LABEL}>Tags (up to {MAX_TAGS})</label>
          <div className="flex gap-2">
            <Input id={tagsId} value={tagInput} placeholder="e.g. platformer, puzzle" disabled={step !== null || tags.length >= MAX_TAGS}
              onChange={(event) => setTagInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addTag(); } }} />
            <Button type="button" variant="ghost" onClick={addTag} disabled={step !== null || tagInput.trim() === '' || tags.length >= MAX_TAGS}>Add</Button>
          </div>
          {tags.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1">
              {tags.map((tag) => (
                <li key={tag} className="flex items-center gap-1 rounded bg-[var(--sf-bg-elevated)] pl-2 text-xs">
                  {tag}
                  <button type="button" aria-label={`Remove the tag ${tag}`} disabled={step !== null} className="flex h-6 w-6 items-center justify-center" onClick={() => change(() => setTags(tags.filter((other) => other !== tag)))}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {outcome?.status === 'stopped' && <InlineAlert variant="error">{outcome.message}</InlineAlert>}
      </form>
    </Dialog>
  );
}

function Published({ outcome, title, onClose }: { outcome: Extract<PublishOutcome, { status: 'published' }>; title: string; onClose: () => void }) {
  const [told, setTold] = useState('');
  const address = new URL(outcome.url, window.location.origin).href;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setTold('The link is copied.');
    } catch {
      setTold('The browser did not allow copying. Select the link and copy it.');
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title, url: address });
    } catch (error) {
      // The author has closed the browser's menu.
      if ((error as { name?: unknown }).name !== 'AbortError') setTold('The browser could not share it. Copy the link instead.');
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title="Your game is published"
      actions={(
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          {typeof navigator.share === 'function' && <Button variant="ghost" onClick={() => { void share(); }}>Share</Button>}
          <Button onClick={() => { void copy(); }}>Copy link</Button>
        </>
      )}
    >
      <div className="space-y-3 text-sm">
        <p>Anyone with this link can play it:</p>
        <p><a href={address} target="_blank" rel="noreferrer" className="break-all text-[var(--sf-accent)] underline">{address}</a></p>
        {outcome.sceneName !== null && <p>The game is the scene &quot;{outcome.sceneName}&quot;.</p>}
        {outcome.note !== null && <InlineAlert variant="warning">{outcome.note}</InlineAlert>}
        <p role="status">{told}</p>
      </div>
    </Dialog>
  );
}
