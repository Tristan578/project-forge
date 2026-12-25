/**
 * Tutorial flow definitions for guided onboarding.
 * Each tutorial consists of steps that guide the user through core workflows.
 */

/** What a step waits for. `lib/onboarding/tutorialActions.ts` decides when it is done. */
export interface TutorialAction {
  type:
    | 'select-entity' | 'transform-change' | 'material-change' | 'entity-created' | 'physics-enabled'
    | 'script-added' | 'script-edit' | 'chat-open' | 'chat-message' | 'play-mode' | 'edit-mode';
  /** The start of the object's name, or the body type for `physics-enabled`. */
  value?: string;
}

export interface TutorialStep {
  id: string;
  title: string;
  description: string;
  /** What to read instead on a small window, where the panels are drawers. */
  compactDescription?: string;
  /**
   * CSS selector of the element to highlight (empty for intro slides). With several, the first one
   * that can be seen: a control, else the heading of its closed section, else the button that opens
   * the panel on a small window.
   */
  target?: string | readonly string[];
  /** Position of instruction bubble relative to target; `corner` is inside it, at the bottom left */
  targetPosition?: 'top' | 'bottom' | 'left' | 'right' | 'corner';
  /** Action required from user before proceeding */
  actionRequired?: TutorialAction;
  /**
   * Go to the next step by itself once the action is done. Not for something that goes on, such as
   * dragging an arrow or choosing a color: the next step takes the focus.
   */
  autoAdvance?: boolean;
  /** Delay in ms before showing step (for animations) */
  delay?: number;
}

export interface TutorialFlow {
  id: string;
  name: string;
  description: string;
  difficulty: 'beginner' | 'intermediate' | 'advanced';
  estimatedMinutes: number;
  persona: 'beginner' | 'hobbyist' | 'developer' | 'ai-first';
  steps: TutorialStep[];
  tags: string[];
  /**
   * Whether finishing this tutorial means the user has onboarded.
   * `OnboardingChecklist` permanently dismisses itself when an onboarding
   * tutorial completes. A highlight-only tour teaches nothing hands-on, so it
   * sets this to false and leaves the checklist alone (#10171). Default: true.
   */
  completesOnboarding?: boolean;
  /**
   * Whether this tutorial's highlight-only steps (those without an
   * `actionRequired`) block the page: backdrop takes the pointer, clicks
   * outside the bubble are stopped, Tab is trapped and the bubble is
   * `aria-modal`. Opt-in, set only by a tour that promises it changes nothing,
   * so a stray click on a highlighted control cannot break that promise
   * (#10171). Every other tutorial stays non-modal: their closing cards say
   * "Press Stop" while the engine is still in play mode, and a blocked page
   * would leave the user unable to do it. Steps with an `actionRequired` never
   * block, even here. Default: false.
   */
  blocksPage?: boolean;
  /** The tutorial after this one, offered on the last card. */
  next?: string;
  /** The steps use sections of the Inspector that the level "Beginner" hides, so starting it raises the level. */
  needsLevel?: 'intermediate';
}

// Controls that several steps point at. A name in "quotes" in a description is the name of a
// control as the editor shows it; `e2e/engine/tutorials.spec.ts` follows them word for word.
/** On a small window only: the X of an open drawer, which covers what the step needs. */
const CLOSE_PANEL = '[data-testid="drawer-close"]';
/** The open menu, so that the card stands beside it and not on it; else its button. */
const ADD_ENTITY = [CLOSE_PANEL, '[role="menu"][aria-label="Add entity"]', 'button[aria-label="Add Entity"]'];
const VIEWPORT = '#game-canvas';
const PLAY = [CLOSE_PANEL, '[data-testid="play-controls-play"]'];
const STOP = '[data-testid="play-controls-stop"]';
/** On a small window only: opens the drawer with the Inspector. */
const OPEN_INSPECTOR = 'button[aria-label="Inspector"]';
const sectionHeading = (id: string) => `[aria-controls="collapsible-panel-${id}"]`;

const stopStep: TutorialStep = {
  id: 'press-stop',
  title: 'Back to Editing',
  description: 'While the game plays, you cannot edit. Press "Stop" to go back to editing.',
  target: STOP,
  targetPosition: 'bottom',
  actionRequired: { type: 'edit-mode' },
  autoAdvance: true,
};

// Tutorial 1: Your First Scene
export const TUTORIAL_FIRST_SCENE: TutorialFlow = {
  id: 'first-scene',
  name: 'Your First Scene',
  description: 'Learn the basics of creating a 3D scene with objects and lighting',
  difficulty: 'beginner',
  estimatedMinutes: 3,
  persona: 'beginner',
  tags: ['3D', 'Basics', 'Essential'],
  next: 'make-it-move',
  steps: [
    {
      id: 'welcome',
      title: 'Welcome to SpawnForge',
      description: "Let's build your first 3D scene together. You'll create a colorful cube and add a light. Press Next to begin.",
    },
    {
      id: 'add-cube',
      title: 'Add a Cube',
      description: 'Press "Add Entity" (the plus sign) and choose "Cube".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: { type: 'entity-created', value: 'Cube' },
      autoAdvance: true,
    },
    {
      id: 'select-cube',
      title: 'Select It',
      description: 'Click the cube in the scene. Colored arrows appear on it, and the panel on the right shows its settings.',
      compactDescription: 'Tap the cube in the scene. Colored arrows appear on it.',
      target: VIEWPORT,
      targetPosition: 'corner',
      actionRequired: { type: 'select-entity', value: 'Cube' },
      autoAdvance: true,
    },
    {
      id: 'move-cube',
      title: 'Move It',
      description: 'Drag the green arrow to lift the cube up. When you like its place, press Next.',
      target: VIEWPORT,
      targetPosition: 'corner',
      actionRequired: { type: 'transform-change' },
    },
    {
      id: 'change-color',
      title: 'Add Some Color',
      description: 'In the "Material" section of the Inspector, click the box beside "Color" and pick a color. Then press Next.',
      compactDescription: 'Open "Inspector" at the bottom right. In the "Material" section, tap the box beside "Color" and pick a color. Then press Next.',
      target: ['[data-testid="material-base-color"]', sectionHeading('material'), '#tab-inspector', OPEN_INSPECTOR],
      targetPosition: 'left',
      actionRequired: { type: 'material-change' },
    },
    {
      id: 'add-light',
      title: 'Let There Be Light',
      description: 'Press "Add Entity" again and choose "Directional Light". It shines on the whole scene, like the sun.',
      compactDescription: 'Press "Close panel" (the X beside it). Then press "Add Entity" again and choose "Directional Light".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: { type: 'entity-created', value: 'Directional Light' },
      autoAdvance: true,
    },
    {
      id: 'press-play',
      title: 'See Your Creation',
      description: 'Press "Play" to see your scene as a player does.',
      target: PLAY,
      targetPosition: 'bottom',
      actionRequired: { type: 'play-mode' },
      autoAdvance: true,
      delay: 1000,
    },
    stopStep,
    {
      id: 'congratulations',
      title: 'You Did It!',
      description: "You've created your first 3D scene. In the next tutorial you make the cube turn.",
    },
  ],
};

// Tutorial 2: Make It Move
export const TUTORIAL_MAKE_IT_MOVE: TutorialFlow = {
  id: 'make-it-move',
  name: 'Make It Move',
  description: 'Add a script to make your objects come alive',
  difficulty: 'beginner',
  estimatedMinutes: 3,
  persona: 'beginner',
  tags: ['Scripting', 'Basics'],
  next: 'physics-playground',
  steps: [
    {
      id: 'welcome',
      title: "Let's Add Movement",
      description: "Now let's make things move. A script tells an object what to do while the game plays. You need no code for this one.",
    },
    {
      id: 'select-cube',
      title: 'Select Your Cube',
      description: 'Click a cube in the scene to select it. No cube yet? Press "Add Entity" and choose "Cube" first.',
      target: VIEWPORT,
      targetPosition: 'corner',
      actionRequired: { type: 'select-entity', value: 'Cube' },
      autoAdvance: true,
    },
    {
      id: 'add-script',
      title: 'Give It a Script',
      description: 'In the "Script" section of the Inspector, press "Add Script". The script of your cube opens.',
      compactDescription: 'Open "Inspector" at the bottom right. In the "Script" section, press "Add Script". The script of your cube opens.',
      target: ['[data-testid="script-add"]', '[data-testid="script-open"]', sectionHeading('script'), '#tab-inspector', OPEN_INSPECTOR],
      targetPosition: 'left',
      actionRequired: { type: 'script-added' },
      autoAdvance: true,
    },
    {
      id: 'choose-template',
      title: 'Use a Finished Script',
      description: 'Above the code, open the list "Template..." and choose "Rotating Object".',
      target: ['[data-testid="script-template"]', '[data-testid="script-open"]', OPEN_INSPECTOR],
      targetPosition: 'bottom',
      actionRequired: { type: 'script-edit' },
      autoAdvance: true,
    },
    {
      id: 'press-play',
      title: 'Watch It Turn',
      description: 'Press "Play" and watch your cube turn!',
      compactDescription: 'Press "Close panel" (the X beside it). Then press "Play" and watch your cube turn!',
      target: PLAY,
      targetPosition: 'bottom',
      actionRequired: { type: 'play-mode' },
      autoAdvance: true,
      delay: 3000,
    },
    stopStep,
    {
      id: 'congratulations',
      title: 'Great Work!',
      description: "You've given an object something to do. The other scripts in the list work the same way: choose one and press Play.",
    },
  ],
};

// Tutorial 3: Build with AI
export const TUTORIAL_AI_CHAT: TutorialFlow = {
  id: 'ai-chat',
  name: 'Build with AI',
  description: 'Use AI chat to build scenes and add interactivity in seconds',
  difficulty: 'beginner',
  estimatedMinutes: 5,
  persona: 'ai-first',
  tags: ['AI', 'Chat', 'Essential'],
  steps: [
    {
      id: 'welcome',
      title: 'AI-Powered Building',
      description: "Let's have the assistant build a scene. You will send it two messages, and each one uses tokens from your balance.",
    },
    {
      id: 'open-chat',
      title: 'Open the AI Chat',
      description: 'Press Ctrl+K (Cmd+K on a Mac) to open the "AI Chat".',
      compactDescription: 'Open "Inspector" at the bottom right and choose the tab "AI Chat".',
      target: ['[data-testid="chat-overlay"]', '#tab-chat', OPEN_INSPECTOR],
      targetPosition: 'left',
      actionRequired: { type: 'chat-open' },
      autoAdvance: true,
    },
    {
      id: 'first-prompt',
      title: 'Your First Message',
      description: 'Type: Create a scene with a red sphere on a green plane. Then press Enter. Press Next here when the assistant has finished.',
      target: ['[data-testid="chat-overlay"]', '#tabpanel-chat'],
      targetPosition: 'left',
      actionRequired: { type: 'chat-message' },
    },
    {
      id: 'add-physics',
      title: 'Add Some Life',
      description: 'Now type: Make the sphere bounce. Press Enter, wait until the assistant has finished, and press Next.',
      target: ['[data-testid="chat-overlay"]', '#tabpanel-chat'],
      targetPosition: 'left',
      actionRequired: { type: 'chat-message' },
    },
    {
      id: 'press-play',
      title: 'See It in Action',
      description: 'Press Ctrl+K again to close the chat. Then press "Play".',
      compactDescription: 'Press "Close panel" (the X beside it). Then press "Play".',
      target: PLAY,
      targetPosition: 'bottom',
      actionRequired: { type: 'play-mode' },
      autoAdvance: true,
      delay: 3000,
    },
    stopStep,
    {
      id: 'congratulations',
      title: 'Explore Further',
      description: 'Ask the assistant to add more objects, change colors, or add sound effects!',
    },
  ],
};

// Tutorial 4: Physics Playground
export const TUTORIAL_PHYSICS: TutorialFlow = {
  id: 'physics-playground',
  name: 'Physics Playground',
  description: 'Drop a ball onto the ground, with gravity and collisions',
  difficulty: 'intermediate',
  estimatedMinutes: 5,
  persona: 'hobbyist',
  tags: ['Physics', '3D'],
  needsLevel: 'intermediate',
  steps: [
    {
      id: 'welcome',
      title: 'Drop a Ball',
      description: "Let's make a ground and drop a ball on it. The Inspector now also shows the section for physics.",
    },
    {
      id: 'add-plane',
      title: 'Create a Ground',
      description: 'Press "Add Entity" and choose "Plane".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: { type: 'entity-created', value: 'Plane' },
      autoAdvance: true,
    },
    {
      id: 'select-plane',
      title: 'Select the Ground',
      description: 'Click the plane in the scene to select it.',
      target: VIEWPORT,
      targetPosition: 'corner',
      actionRequired: { type: 'select-entity', value: 'Plane' },
      autoAdvance: true,
    },
    {
      id: 'ground-physics',
      title: 'Make It Solid',
      description: 'In the "Physics" section of the Inspector, tick "Enabled" and set "Body Type" to "Fixed". The ground is solid now and stays where it is.',
      compactDescription: 'Open "Inspector" at the bottom right and choose its first tab. In the "Physics" section, tick "Enabled" and set "Body Type" to "Fixed". The ground is solid now and stays where it is.',
      target: ['[data-testid="physics-settings"]', sectionHeading('physics'), '#tab-inspector', OPEN_INSPECTOR],
      targetPosition: 'left',
      actionRequired: { type: 'physics-enabled', value: 'fixed' },
      autoAdvance: true,
    },
    {
      id: 'add-sphere',
      title: 'Add a Ball',
      description: 'Press "Add Entity" and choose "Sphere".',
      compactDescription: 'Press "Close panel" (the X beside it). Then press "Add Entity" and choose "Sphere".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: { type: 'entity-created', value: 'Sphere' },
      autoAdvance: true,
    },
    {
      id: 'select-sphere',
      title: 'Select the Ball',
      description: 'Click the ball in the scene to select it.',
      target: VIEWPORT,
      targetPosition: 'corner',
      actionRequired: { type: 'select-entity', value: 'Sphere' },
      autoAdvance: true,
    },
    {
      id: 'lift-sphere',
      title: 'Lift It Up',
      description: 'Drag the green arrow to lift the ball high above the ground. Then press Next.',
      target: VIEWPORT,
      targetPosition: 'corner',
      actionRequired: { type: 'transform-change' },
    },
    {
      id: 'ball-physics',
      title: 'Let It Fall',
      description: 'In the "Physics" section, tick "Enabled" for the ball too. Its "Body Type" is "Dynamic", which means that it falls.',
      compactDescription: 'Open "Inspector" again. In the "Physics" section, tick "Enabled" for the ball too. Its "Body Type" is "Dynamic", which means that it falls.',
      target: ['[data-testid="physics-settings"]', sectionHeading('physics'), '#tab-inspector', OPEN_INSPECTOR],
      targetPosition: 'left',
      actionRequired: { type: 'physics-enabled', value: 'dynamic' },
      autoAdvance: true,
    },
    {
      id: 'press-play',
      title: 'Watch Gravity',
      description: 'Press "Play" and watch the ball fall onto the ground!',
      compactDescription: 'Press "Close panel" (the X beside it). Then press "Play" and watch the ball fall onto the ground!',
      target: PLAY,
      targetPosition: 'bottom',
      actionRequired: { type: 'play-mode' },
      autoAdvance: true,
      delay: 3000,
    },
    stopStep,
    {
      id: 'congratulations',
      title: 'Experiment',
      description: 'Select the ball and try other values for Restitution (how much it bounces) and Gravity in the Physics section.',
    },
  ],
};

// Tour: What can SpawnForge do? (#10171)
//
// Highlight-only on purpose. No step has an `actionRequired`, so nothing
// dispatches a command, calls AI or changes the scene; the user only reads
// and presses Next. That is the whole contract: a curious creator can see
// where AI building, playing and exporting live before spending tokens.
// `blocksPage: true` makes that hold even against a stray click or Tab onto a
// highlighted control; no other tutorial sets it.
//
// Targets are dedicated data-testids, not labels: `aria-label="Play"` also
// matches the Adaptive Music inspector's preview button, and a paused editor
// shows Resume instead of Play. In the compact layout there is no Export
// control, so that step renders as an untargeted card and says how to export
// from there: the AI chat's export_game, which writes an HTML file or a zip
// (no embed code) and, being a chat message, is charged up front by
// /api/chat. The step says so, because this tour's promise is showing what
// costs tokens before anyone spends them.
export const TUTORIAL_CAPABILITIES: TutorialFlow = {
  id: 'capabilities',
  name: 'What can SpawnForge do?',
  description: 'A one-minute look at where AI building, playing and exporting live',
  difficulty: 'beginner',
  estimatedMinutes: 1,
  persona: 'beginner',
  tags: ['Overview', 'Essential'],
  completesOnboarding: false,
  blocksPage: true,
  steps: [
    {
      id: 'intro',
      title: 'What can SpawnForge do?',
      description:
        "Here's where the main tools live. This tour only points at things: it doesn't spend tokens or change your scene.",
    },
    {
      id: 'build-with-ai',
      title: 'Build a game with AI',
      description:
        'Describe the game you want and SpawnForge designs and builds a playable scene from it. AI building uses tokens from your balance.',
      target: '[data-testid="quick-start-trigger"]',
      targetPosition: 'bottom',
    },
    {
      id: 'play',
      title: 'Play it',
      description: 'Run your game right here in the editor. Press Stop to go back to editing.',
      target: '[data-testid="play-controls-play"]',
      targetPosition: 'bottom',
    },
    {
      id: 'export',
      title: 'Share it',
      description:
        "Export your game as a single HTML file or a zip you can host, or copy embed code for your site. On a small screen there's no Export button: ask the AI chat to export it as an HTML file or a zip instead. That's a chat message, so it uses tokens.",
      target: '[data-testid="scene-toolbar-export"]',
      targetPosition: 'bottom',
    },
  ],
};

// Tutorial registry
export const TUTORIALS: TutorialFlow[] = [
  TUTORIAL_FIRST_SCENE,
  TUTORIAL_MAKE_IT_MOVE,
  TUTORIAL_AI_CHAT,
  TUTORIAL_PHYSICS,
  TUTORIAL_CAPABILITIES,
];

/**
 * Whether completing the tutorial with this id counts as onboarding. Ids not in
 * the registry count, which keeps the checklist's historical behaviour for any
 * completion record written by an older build.
 */
export function tutorialCompletesOnboarding(id: string): boolean {
  return TUTORIALS.find((t) => t.id === id)?.completesOnboarding !== false;
}
