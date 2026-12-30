/**
 * Tutorial flow definitions for guided onboarding.
 * Each tutorial consists of steps that guide the user through core workflows.
 */

export interface TutorialStep {
  id: string;
  title: string;
  description: string;
  /** CSS selector of element to highlight (empty for intro slides) */
  target?: string;
  /** Highlighted while the target is not on the screen: what brings it there, such as the button of a drawer on a phone */
  opener?: string;
  /** Position of instruction bubble relative to target */
  targetPosition?: 'top' | 'bottom' | 'left' | 'right';
  /** Action required from user before proceeding */
  actionRequired?: {
    /** `shows` is done as soon as something that matches the selector in `value` is on the screen. */
    type: 'shows' | 'select-entity' | 'transform-change' | 'material-change' | 'entity-created' | 'play-mode' | 'edit-mode' | 'script-edit' | 'physics-enabled';
    value?: string; // Expected value (an entity type, or the id of a script template)
  };
  /** Auto-advance to next step after action completes */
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
}

const SCRIPT_TEMPLATE_MENU = '[aria-label="Apply script template"]';
const ADD_ENTITY = '[aria-label="Add Entity"]';
/** On a phone the Inspector and the Scene Hierarchy are drawers, with these buttons. */
const OPENS_INSPECTOR = '#tab-inspector, [aria-label="Inspector"]';
const OPENS_HIERARCHY = '[aria-label="Scene Hierarchy"]';
/** The heading of a section of the Inspector. It is there when the section is closed, too. */
const inspectorSection = (id: string) => `[aria-controls="collapsible-panel-${id}"]`;

// Tutorial 1: Your First Scene
export const TUTORIAL_FIRST_SCENE: TutorialFlow = {
  id: 'first-scene',
  name: 'Your First Scene',
  description: 'Learn the basics of creating a 3D scene with entities and lighting',
  difficulty: 'beginner',
  estimatedMinutes: 3,
  persona: 'beginner',
  tags: ['3D', 'Basics', 'Essential'],
  steps: [
    {
      id: 'welcome',
      title: 'Welcome to SpawnForge',
      description: "Let's build your first 3D scene together. You'll create a colorful cube and add lighting. Click Next to begin.",
    },
    {
      id: 'add-cube',
      title: 'Add a Cube',
      description: 'Press the plus button, "Add Entity", and choose "Cube".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: {
        type: 'entity-created',
        value: 'cube',
      },
      autoAdvance: true,
    },
    {
      id: 'move-cube',
      title: 'Transform Your Entity',
      description: 'With the cube selected, the Inspector shows its "Position": X, Y and Z. Raise the second number, Y, to move the cube up. Dragging the green arrow in the scene does the same.',
      target: inspectorSection('transform'),
      opener: OPENS_INSPECTOR,
      targetPosition: 'left',
      actionRequired: {
        type: 'transform-change',
      },
      autoAdvance: true,
    },
    {
      id: 'change-color',
      title: 'Add Some Color',
      description: 'In the Inspector, find the "Material" section. Click the box beside "Color" and choose a color.',
      target: inspectorSection('material'),
      opener: OPENS_INSPECTOR,
      targetPosition: 'left',
      actionRequired: {
        type: 'material-change',
      },
      autoAdvance: true,
    },
    {
      id: 'add-light',
      title: 'Let There Be Light',
      description: 'Press "Add Entity" again and choose "Directional Light" to light your scene.',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: {
        type: 'entity-created',
        value: 'directional_light',
      },
      autoAdvance: true,
    },
    {
      id: 'press-play',
      title: 'See Your Creation',
      description: 'Click the Play button to enter Play Mode and see your scene in action.',
      target: '[aria-label="Play"]',
      targetPosition: 'bottom',
      actionRequired: {
        type: 'play-mode',
      },
      autoAdvance: true,
      delay: 1000,
    },
    {
      id: 'congratulations',
      title: 'You Did It!',
      description: "Congratulations! You've created your first 3D scene. Press Stop to return to Edit Mode, or continue to the next tutorial to learn about scripting.",
    },
  ],
};

// Tutorial 2: Make It Move
export const TUTORIAL_MAKE_IT_MOVE: TutorialFlow = {
  id: 'make-it-move',
  name: 'Make It Move',
  description: 'Add scripted behavior to make your entities come alive',
  difficulty: 'beginner',
  estimatedMinutes: 4,
  persona: 'beginner',
  tags: ['Scripting', 'Basics'],
  steps: [
    {
      id: 'welcome',
      title: 'Let\'s Add Movement',
      description: 'Now let\'s make things move! We\'ll add a script to make your cube rotate.',
    },
    {
      id: 'select-cube',
      title: 'Select Your Cube',
      description: 'Click the cube in the scene, or its name in the "Scene Hierarchy", to select it.',
      target: '[data-editor-region="hierarchy"]',
      opener: OPENS_HIERARCHY,
      targetPosition: 'right',
      actionRequired: {
        type: 'select-entity',
      },
      autoAdvance: true,
    },
    {
      id: 'open-script-tab',
      title: 'Give It a Script',
      description: 'In the Inspector, find the "Script" section and click "Add Script". The script opens. If the cube has one already, click "Open Script".',
      target: inspectorSection('script'),
      opener: OPENS_INSPECTOR,
      targetPosition: 'left',
      actionRequired: {
        type: 'shows',
        value: SCRIPT_TEMPLATE_MENU,
      },
      autoAdvance: true,
    },
    {
      id: 'choose-template',
      title: 'Use a Script Template',
      description: 'In the script panel, open the list "Template..." and choose "Rotating Object".',
      target: SCRIPT_TEMPLATE_MENU,
      targetPosition: 'left',
      actionRequired: {
        type: 'script-edit',
        value: 'rotating_object',
      },
      autoAdvance: true,
    },
    {
      id: 'press-play',
      title: 'Watch It Spin',
      description: 'Click Play to see your cube rotate!',
      target: '[aria-label="Play"]',
      targetPosition: 'bottom',
      actionRequired: {
        type: 'play-mode',
      },
      autoAdvance: true,
      delay: 1000,
    },
    {
      id: 'congratulations',
      title: 'Great Work!',
      description: "You've learned how to add behavior to your entities using scripts. Press Stop to return to Edit Mode.",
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
      description: 'Let\'s use AI to build a scene in seconds. You\'ll see how powerful natural language can be!',
    },
    {
      id: 'open-chat',
      title: 'Open AI Chat',
      description: 'Press Ctrl+K (or Cmd+K on Mac) to open the AI Chat. On a phone, open the Inspector and choose "AI Chat" at its top.',
      target: '[title="AI Chat (Ctrl+K)"]',
      opener: '#tab-chat, [aria-label="Inspector"]',
      targetPosition: 'right',
      actionRequired: {
        type: 'shows',
        value: '[aria-label="Chat message"]',
      },
      autoAdvance: true,
    },
    {
      id: 'first-prompt',
      title: 'Your First AI Command',
      description: 'Type this message and press Enter: Create a scene with a red sphere on a green plane. It uses tokens. Click Next when the answer is there.',
    },
    {
      id: 'add-physics',
      title: 'Add Interactivity',
      description: 'Now type: Make the sphere bounce. Click Next when it is done, and close the chat.',
    },
    {
      id: 'press-play',
      title: 'See It In Action',
      description: 'Click Play to see the bouncing sphere!',
      target: '[aria-label="Play"]',
      targetPosition: 'bottom',
      actionRequired: {
        type: 'play-mode',
      },
      autoAdvance: true,
      delay: 1000,
    },
    {
      id: 'congratulations',
      title: 'Explore Further',
      description: 'Try asking the AI to add more objects, change colors, or add sound effects!',
    },
  ],
};

// Tutorial 4: Physics Playground
export const TUTORIAL_PHYSICS: TutorialFlow = {
  id: 'physics-playground',
  name: 'Physics Playground',
  description: 'Create a physics simulation with gravity and collisions',
  difficulty: 'intermediate',
  estimatedMinutes: 5,
  persona: 'hobbyist',
  tags: ['Physics', '3D'],
  steps: [
    {
      id: 'welcome',
      title: 'Build a Physics Scene',
      description: 'Let\'s build a physics playground! You\'ll create a ground and watch a ball fall.',
    },
    {
      id: 'add-plane',
      title: 'Create a Ground',
      description: 'Press "Add Entity" and choose "Plane".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: {
        type: 'entity-created',
        value: 'plane',
      },
      autoAdvance: true,
    },
    {
      id: 'add-sphere',
      title: 'Add a Ball',
      description: 'Press "Add Entity" again and choose "Sphere".',
      target: ADD_ENTITY,
      targetPosition: 'right',
      actionRequired: {
        type: 'entity-created',
        value: 'sphere',
      },
      autoAdvance: true,
    },
    {
      id: 'show-physics',
      title: 'Show the Physics Section',
      description: 'At first the Inspector shows only the basics. Click "Complexity Level" and choose "Intermediate". Physics is then in the Inspector.',
      target: '[title="Complexity Level"]',
      targetPosition: 'right',
      actionRequired: {
        type: 'shows',
        value: inspectorSection('physics'),
      },
      autoAdvance: true,
    },
    {
      id: 'enable-physics',
      title: 'Enable Physics',
      description: 'With the sphere selected, find the "Physics" section in the Inspector and check "Enabled". Its "Body Type" is then "Dynamic": it falls.',
      target: inspectorSection('physics'),
      opener: OPENS_INSPECTOR,
      targetPosition: 'left',
      actionRequired: {
        type: 'physics-enabled',
      },
      autoAdvance: true,
    },
    {
      id: 'press-play',
      title: 'Watch Gravity',
      description: 'Click Play to watch the sphere fall!',
      target: '[aria-label="Play"]',
      targetPosition: 'bottom',
      actionRequired: {
        type: 'play-mode',
      },
      autoAdvance: true,
      delay: 1000,
    },
    {
      id: 'congratulations',
      title: 'Experiment',
      description: 'Press Stop. Then try other values for "Friction" and "Restitution" in the "Physics" section, or enable physics for the plane too, so that the ball lands on it.',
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
