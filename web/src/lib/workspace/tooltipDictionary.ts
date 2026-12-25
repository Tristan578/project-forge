/**
 * Plain-English tooltip definitions for technical game development terms.
 * Used by the InfoTooltip component to help non-developer users.
 *
 * Guidelines: Write for someone making their first game. Avoid jargon.
 * Use analogies to real-world objects when possible.
 */
export const TOOLTIP_DICTIONARY: Record<string, string> = {
  // ── Transform ──
  position: 'Where the object sits in the 3D world (X = left/right, Y = up/down, Z = forward/back)',
  rotation: 'How the object is tilted or turned, in degrees around each axis',
  scale: 'How big or small the object is along each axis (1 = normal size)',
  name: 'A label to identify this object in the scene — choose something descriptive',

  // ── Post-processing ──
  bloom: 'Makes bright areas glow and bleed light, creating a cinematic or dreamy look',
  fog: 'Gradually fades distant objects into a color, adding depth and atmosphere',
  msaa: 'Smooths jagged edges on object outlines for a cleaner image',
  ssao: 'Adds subtle shadows in crevices and corners for more realistic depth',
  chromaticAberration: 'Splits colors at the edges of the screen, like a camera lens effect',
  depthOfField: 'Blurs objects far from the camera focus point, like a real camera',
  motionBlur: 'Adds a blur trail to fast-moving objects for a sense of speed',
  sharpening: 'Enhances edge detail to make the image look crisper',
  colorGrading: 'Adjusts the overall color mood of the scene (exposure, contrast, saturation)',
  bloomIntensity: 'How strong the glow effect is — higher values make bright areas glow more',
  bloomLowFreqBoost: 'Spreads the glow further from the bright source, like a haze',
  bloomHighPass: 'The brightness threshold — only areas brighter than this will glow',
  bloomThreshold: 'The minimum brightness for the glow to start appearing',
  bloomSoftness: 'How gradually the glow fades at its edges',
  bloomMode: 'Energy Conserving keeps the image brightness balanced; Additive just adds extra light',
  caIntensity: 'How far the color channels separate — higher values mean more distortion',
  caMaxSamples: 'Quality of the color split effect — more samples = smoother but slower',
  exposure: 'Overall brightness of the scene — like adjusting a camera\'s light sensitivity',
  temperature: 'Shifts colors warm (yellow/orange) or cool (blue) — like indoor vs outdoor lighting',
  tint: 'Shifts colors between green and magenta',
  hue: 'Rotates all colors around the color wheel',
  saturation: 'How vivid the colors are — 0 = grayscale, higher = more colorful',
  contrast: 'The difference between light and dark areas — higher = more dramatic',
  gamma: 'Fine-tunes the mid-brightness levels of the image',
  gain: 'Multiplies the brightness of the bright areas',
  lift: 'Raises the brightness of the dark areas',
  shadows: 'Adjustments that only affect the darkest parts of the image',
  midtones: 'Adjustments that only affect the medium-brightness parts of the image',
  highlights: 'Adjustments that only affect the brightest parts of the image',
  sharpenStrength: 'How aggressively edges are enhanced — too high can look crunchy',
  sharpenDenoise: 'Reduces noise while sharpening to prevent amplifying grain',
  ssaoQuality: 'Detail level of the shadow calculation — higher quality is slower but looks better',
  dofMode: 'Gaussian is faster but less realistic; Bokeh mimics actual camera lens blur',
  dofFocalDist: 'The distance from the camera where objects are perfectly sharp',
  dofAperture: 'Controls how much background blur there is — lower f-stop = more blur',
  dofMaxBlur: 'Limits how blurry the most out-of-focus areas can get',
  motionBlurShutter: 'Shutter angle — wider angle captures more motion, creating stronger blur',
  motionBlurSamples: 'How many steps are used to calculate the blur trail — more = smoother',

  // ── Material base ──
  metallic: 'How metal-like the surface appears — 0 = plastic/wood, 1 = polished metal',
  roughness: 'How smooth the surface is — 0 = mirror-like, 1 = matte/chalk',
  emissive: 'Makes the surface glow as if it produces its own light',
  emissiveStrength: 'How bright the glow is — higher values make it visible even in bright scenes',
  normalMap: 'A texture that fakes bumps and dents on a flat surface without adding geometry',
  alphaMode: 'Controls transparency — Opaque (solid), Blend (transparent), Mask (cutout)',
  reflectance: 'How much light bounces off non-metal surfaces — higher = shinier',
  clearcoat: 'Adds a thin glossy layer on top, like car paint or lacquered wood',
  doubleSided: 'Renders both sides of the surface — useful for thin objects like leaves or paper',
  opacity: 'How see-through the material is — 0 = invisible, 1 = fully solid',
  unlit: 'Ignores all lighting and shows the flat color — useful for UI elements or stylized art',
  baseColor: 'The main color of the surface before any lighting is applied',
  materialPreset: 'Pre-made material settings you can apply as a starting point',

  // ── Shader effects ──
  shaderType: 'Visual effects applied on top of the base material',
  dissolve: 'Makes the object gradually disappear with a burning-edge effect',
  hologram: 'Adds scan lines and transparency for a sci-fi holographic look',
  forceField: 'A glowing energy shield effect around the object',
  fresnel: 'A glow effect that appears around the edges/silhouette of an object',
  toon: 'Cel-shading — uses flat color bands instead of smooth gradients for a cartoon look',
  shaderEmission: 'How bright the shader effect glows',
  dissolveThreshold: 'How far the dissolve has progressed — 0 = fully visible, 1 = fully dissolved',
  dissolveEdgeWidth: 'Width of the glowing edge during the dissolve transition',
  noiseScale: 'Size of the random pattern used — smaller = finer detail, larger = chunkier',
  scanFreq: 'How many scan lines appear on the hologram',
  scanSpeed: 'How fast the scan lines scroll across the hologram',
  fresnelPower: 'How far the glow extends inward from the edges — higher = thinner edge glow',
  scrollX: 'How fast the texture scrolls horizontally',
  scrollY: 'How fast the texture scrolls vertically',
  distortion: 'How much the surface pattern warps and bends',
  toonBands: 'Number of flat color steps in the cel-shading — fewer = more stylized',

  // ── Textures ──
  baseColorTexture: 'An image applied to the surface as its main color/pattern',
  metalRoughTexture: 'An image that defines which parts are metallic (blue) and rough (green)',
  occlusionTexture: 'An image that darkens crevices and cavities for subtle realistic shadowing',
  emissiveTexture: 'An image that defines which parts of the surface glow',
  textures: 'Images applied to the surface to add detail, color, and realism',

  // ── UV Transform ──
  uvOffsetX: 'Slides the texture left or right on the surface',
  uvOffsetY: 'Slides the texture up or down on the surface',
  uvScaleX: 'Stretches or tiles the texture horizontally — 2 = repeats twice',
  uvScaleY: 'Stretches or tiles the texture vertically — 2 = repeats twice',
  uvRotation: 'Rotates the texture on the surface, in degrees',

  // ── Parallax Mapping ──
  parallaxMapping: 'Fakes depth on a flat surface by shifting the texture based on view angle',
  depthMap: 'A grayscale image defining which areas appear raised or sunken',
  depthScale: 'How deep the fake 3D effect appears — higher = more pronounced',
  parallaxMethod: 'Occlusion is faster; Relief is more accurate with steep angles',
  parallaxMaxLayers: 'How many steps are used to trace the depth — more = better quality, slower',
  parallaxReliefSteps: 'Extra refinement steps for the Relief method — improves accuracy',

  // ── Clearcoat ──
  clearcoatIntensity: 'How visible the glossy top layer is — like a freshly waxed car',
  clearcoatRoughness: 'How smooth the glossy layer is — 0 = perfect mirror, 1 = matte',
  clearcoatMap: 'An image that controls where the clearcoat appears',
  clearcoatRoughMap: 'An image that varies the clearcoat smoothness across the surface',
  clearcoatNormal: 'An image that adds fine surface detail to just the clearcoat layer',

  // ── Transmission ──
  specularTransmission: 'How much light passes through the object — like glass or water',
  diffuseTransmission: 'How much light scatters through the object — like frosted glass or paper',
  ior: 'Index of Refraction — how much light bends through the material (glass ≈ 1.5, water ≈ 1.33)',
  transmissionThickness: 'How thick the transparent material is — affects how light scatters inside',
  attenuationDist: 'How far light travels inside before being absorbed — shorter = more tinted',
  attenuationColor: 'The color that light takes on as it passes through the material',

  // ── Physics ──
  restitution: 'Bounciness — 0 = no bounce, 1 = full bounce like a rubber ball',
  friction: 'How much surfaces resist sliding — 0 = ice, 1 = sandpaper',
  density: 'Weight of the physics body — heavier objects push lighter ones',
  colliderShape: 'The invisible shape used for physics collision detection',
  sensor: 'Detects overlaps without physically blocking movement — useful for triggers and pickups',
  gravityScale: 'Multiplier for gravity — 0 = weightless, 1 = normal, 2 = double gravity',
  bodyType: 'How the physics body moves — Dynamic (affected by forces), Fixed (immovable), Kinematic (scripted movement)',
  physicsEnabled: 'Turns physics simulation on or off for this object',
  lockTranslation: 'Prevents the object from moving along specific axes',
  lockRotation: 'Prevents the object from rotating around specific axes',

  // ── Lighting ──
  shadowDepthBias: 'Prevents shadow flickering on surfaces — increase if you see stripy shadow artifacts',
  shadowNormalBias: 'Prevents shadows from leaking through thin objects — increase if shadows look wrong',
  intensity: 'How bright the light is — measured in lumens for realistic lighting',
  range: 'How far the light reaches before fading to zero',
  innerAngle: 'The bright center cone of a spotlight',
  outerAngle: 'The soft fade-out edge of a spotlight',
  ambientLight: 'A uniform light applied everywhere, filling in dark shadows',
  lightColor: 'The color of the light emitted',
  lightRadius: 'The physical size of the light source — affects shadow softness',
  lightShadows: 'Whether this light casts shadows from objects',

  // ── Environment ──
  skybox: 'A 360-degree background image that surrounds the entire scene',
  ibl: 'Image-Based Lighting — uses the skybox image to light objects realistically',
  clearColor: 'The background color visible when no skybox is set',
  skyboxBrightness: 'How bright the skybox background appears',
  skyboxRotation: 'Rotates the skybox around the scene',
  qualityPreset: 'Pre-configured rendering quality — higher looks better but may be slower',

  // ── Audio ──
  audioAsset: 'The sound file to play — select from imported audio assets',
  audioBus: 'Which audio group this sound belongs to (e.g., Music, SFX, Voice)',
  audioVolume: 'How loud the sound plays — 0 = silent, 1 = full volume',
  audioPitch: 'Playback speed and pitch — lower = deeper and slower, higher = faster and higher',
  audioLoop: 'Whether the sound repeats when it reaches the end',
  audioSpatial: 'Makes the sound come from a position in 3D space — objects further away sound quieter',
  audioMaxDistance: 'The furthest distance at which the sound can still be heard',
  audioRefDistance: 'The distance at which the sound starts getting quieter',
  audioRolloff: 'How quickly the sound fades with distance — higher = faster fade',
  audioAutoplay: 'Automatically starts playing when the game begins',

  // ── Particles ──
  particlePreset: 'Pre-made particle effects you can use as a starting point',
  particleEnabled: 'Turns the particle effect on or off',
  particleLifetime: 'How long each particle exists before disappearing',
  spawnRate: 'How many new particles are created per second',
  spawnMode: 'Continuous: steady stream, Burst: all at once, Once: single burst then stops',
  spawnCount: 'How many particles spawn in each burst',
  maxParticles: 'The maximum number of particles alive at once — limits performance impact',
  emissionShape: 'The shape of the area where new particles appear',
  emissionRadius: 'How far from the center particles can spawn',
  particleVelocity: 'The initial speed and direction particles move when they spawn',
  particleAcceleration: 'A constant force applied to particles — use negative Y for gravity',
  linearDrag: 'Slows particles down over time — like air resistance',
  particleStartSize: 'How big particles are when they first appear',
  particleEndSize: 'How big particles are just before they disappear — creates grow/shrink effects',
  colorGradient: 'Changes particle color over their lifetime — e.g., orange to red for fire',
  blendMode: 'How particles mix with the background — Additive makes them glow, Alpha Blend is normal',
  particleOrientation: 'How particles face the camera — Billboard always faces you, Velocity Aligned follows direction',
  worldSpace: 'When on, particles stay in place when the emitter moves; when off, they follow the emitter',
  simulationSpace: 'Whether particles move with their parent object (Local) or stay in place (Global)',

  // ── Terrain ──
  terrainResolution: 'The number of grid points — higher = more detailed terrain, but slower',
  terrainSize: 'How large the terrain is in the 3D world',
  terrainNoiseType: 'The mathematical function used to generate random-looking terrain',
  terrainOctaves: 'Layers of detail — more octaves add fine bumps on top of large hills',
  terrainFrequency: 'How close together the hills and valleys are — higher = more features per area',
  terrainAmplitude: 'The overall height variation of the terrain — higher = taller mountains',
  terrainHeightScale: 'Multiplier for the final terrain height',
  terrainSeed: 'A number that determines the random pattern — same seed = same terrain',

  // ── Animation ──
  animationClip: 'The animation sequence to play on this object',
  animationCrossfade: 'How smoothly this animation blends with the previous one — in seconds',
  animationSpeed: 'Playback speed multiplier — 0.5 = half speed, 2 = double speed',
  animationLoop: 'Whether the animation repeats when it reaches the end',
  blendWeights: 'How much each animation contributes when multiple play at once',

  // ── Animation Clip Editor ──
  clipDuration: 'Total length of the animation in seconds',
  clipPlayMode: 'Once: plays then stops, Loop: repeats forever, Ping Pong: plays forward then backward',
  clipAutoplay: 'Automatically starts this animation when entering play mode',
  keyframeTime: 'The time in the animation where this value is set',
  keyframeValue: 'The property value at this point in the animation',
  interpolation: 'How the value transitions between keyframes — Linear is smooth, Step is instant',

  // ── Joints (Physics connections) ──
  jointType: 'The kind of connection between two physics objects',
  jointConnectedTo: 'The other object this joint is attached to',
  jointAnchorSelf: 'Where the joint attaches on this object — relative to its center',
  jointAnchorOther: 'Where the joint attaches on the other object — relative to its center',
  jointAxis: 'The direction the joint can rotate or slide along',
  jointLimits: 'Restricts how far the joint can move or rotate',
  jointMotor: 'Applies force to make the joint move automatically',
  jointMotorVelocity: 'How fast the motor tries to spin or push',
  jointMotorMaxForce: 'The maximum force the motor can apply',

  // ── Game Components ──
  characterController: 'Ready-made movement behavior — makes this object controllable with keyboard/gamepad',
  health: 'Gives this object hit points that decrease when damaged',
  collectible: 'Makes this object a pickup that can be collected by the player',
  damageZone: 'An area that deals damage to objects with Health that enter it',
  checkpoint: 'A save point that records the player\'s progress',
  teleporter: 'Instantly moves the player to a different location when touched',
  movingPlatform: 'A platform that travels between waypoints — players can ride on it',
  triggerZone: 'An invisible area that fires a named event when something enters it',
  spawner: 'Periodically creates new objects at this location',
  follower: 'Makes this object chase another object in the scene',
  projectile: 'A fast-moving object that deals damage on contact',
  winCondition: 'Defines how the player wins the game',

  // Game component fields
  gcSpeed: 'How fast the character moves',
  gcJumpHeight: 'How high the character jumps, in metres. In 2D only a character on a dynamic 2D physics body jumps that high; others get a small hop',
  gravityScale2d: 'How strongly gravity pulls this object down. 0 for a game seen from above: a character then moves in all four directions and does not jump',
  gcGravityScale: 'How strongly gravity pulls this character down',
  gcDoubleJump: 'Allows a second jump while already in the air',
  gcMaxHP: 'The total amount of damage this object can take before being destroyed',
  gcInvincibility: 'Seconds of protection after taking damage — prevents rapid repeat hits',
  gcRespawn: 'Whether the object reappears after being destroyed',
  gcRespawnPoint: 'The position where the object reappears after being destroyed',
  gcDespawnOnDeath: 'Whether the object is removed from the scene at zero health — turn off to leave a wreck, play a death animation, or keep a defeated boss in place',
  gcCollectValue: 'How many points or items this pickup is worth',
  gcDestroyOnCollect: 'Whether the pickup disappears after being collected',
  gcRotateSpeed: 'How fast the pickup spins to attract attention',
  gcDamagePerSecond: 'How much damage this zone deals every second',
  gcOneShot: 'If enabled, deals damage only once then deactivates',
  gcAutoSave: 'Automatically saves progress when the player reaches this checkpoint',
  gcTargetPos: 'The world position the player is teleported to',
  gcCooldown: 'Seconds before the teleporter can be used again',
  gcPlatformSpeed: 'How fast the platform moves between waypoints',
  gcPauseTime: 'How long the platform stops at each waypoint',
  gcLoopMode: 'Ping-Pong goes back and forth, Loop circles around, Once stops at the end',
  gcEventName: 'The name of the event fired — your scripts can listen for this',
  gcTriggerOneShot: 'If enabled, the event fires only once in each play session',
  gcDialogueTree: 'The conversation that starts — make one in the Dialogue Editor',
  gcTriggerRadius: 'How close the player has to come',
  gcRequireInteract: 'If enabled, the player has to press a key when close — otherwise the conversation starts by itself',
  gcInteractKey: 'The input action the player presses — see Input Bindings for its key (interact is E by default)',
  gcDialogueOneShot: 'If enabled, the conversation starts only once in each play session',
  gcEntityType: 'What type of object the spawner creates',
  gcSpawnInterval: 'Seconds between each new object being created',
  gcMaxCount: 'Maximum number of spawned objects alive at once',
  gcSpawnOffset: 'Position offset from the spawner where objects appear',
  gcTargetId: 'The ID of the object to follow or chase',
  gcFollowSpeed: 'How fast this object moves toward its target',
  gcStopDist: 'How close to the target before stopping',
  gcLookAt: 'Whether this object rotates to face its target',
  gcProjectileSpeed: 'How fast the projectile travels',
  gcProjectileDamage: 'How much damage the projectile deals on hit',
  gcProjectileLifetime: 'How long the projectile exists before disappearing',
  gcProjectileGravity: 'Whether gravity affects the projectile\'s flight path',
  gcDestroyOnHit: 'Whether the projectile disappears after hitting something',
  gcWinType: 'What the player needs to do to win — reach a score, collect all items, or reach a goal',
  gcTargetScore: 'The score needed to win the game',
  gcGoalId: 'The ID of the object the player must reach to win',

  // ── Game Camera ──
  // Every `term` the GameCameraInspector references. The panel rendered a (?)
  // for each of these and `InfoTooltip` returned null for all of them, so
  // twelve controls shipped with no help at all; a test now scans the panel's
  // source for `term="…"` and fails on any key missing here.
  gameCameraActive: 'Makes this the camera the game looks through — only one camera can be active at a time',
  gameCameraMode: 'How the camera frames the action — behind the player, first-person, side-on, top-down, fixed, or orbiting',
  // Nothing substitutes the editor selection for a blank target: the engine
  // resolves a missing target to none and skips every arm that reads it, so
  // the camera keeps its mode and never moves. Only Fixed works without one.
  // "Tracks", not "follows": First Person and Orbital use the target too but
  // do not ease toward it, and the guide reserves "follow" for the three
  // modes with Smoothing (docs/features/game-cameras.md).
  gameCameraTarget: 'The ID of the object the camera tracks — every mode except Fixed needs one and will not move without it',
  gameCameraFollowDist: 'How far behind the target the camera sits',
  gameCameraFollowHeight: 'How high above the target the camera floats — a negative value looks up from below',
  gameCameraSmoothing: 'How fast the camera catches up to its target, per second — higher is snappier, lower is floatier, 0 freezes it',
  // Measured from the target's origin: `update_first_person` (game_camera.rs)
  // adds it to the target's translation. A default capsule is centred on its
  // origin, so 1.7 puts the eye about 2.45 above the capsule's base.
  gameCameraFPHeight: 'Eye height above the target\'s origin — its pivot, which is the centre of a default capsule, not its feet. The engine default is 1.7',
  gameCameraMouseSens: 'How far the view turns per pixel of mouse movement, in degrees — small values like 0.1 feel normal',
  gameCameraSideScrollDist: 'How far back from the action the camera sits along the depth axis',
  gameCameraTopDownHeight: 'How high above the target the camera hovers',
  gameCameraOrbitalDist: 'How far from the target the camera circles',
  gameCameraAutoRotate: 'How fast the camera circles on its own, in degrees per second — 0 stops it, a negative value circles the other way',

  // ── Script ──
  script: 'Custom code that runs on this object during gameplay',
  scriptEnabled: 'Whether this script is active during play mode',

  // ── Visibility ──
  visible: 'Whether this object is shown or hidden in the scene',
};
