# SpawnForge ECS Patterns Quick Reference

## Architecture Overview

SpawnForge uses Bevy 0.19 ECS running as WASM in the browser. All engine state is ECS components. No global mutable state. No direct DOM access from Rust.

```
engine/src/
├── core/          # Pure Rust — NO web_sys/js_sys/wasm_bindgen
│   ├── commands/  # JSON command dispatch → pending queue
│   ├── object_changes/ # Changes to components of objects: one ordered queue, one system
│   ├── pending/   # Request queues for everything else
│   └── *.rs       # ECS components, resources, system logic
└── bridge/        # ONLY module allowed web_sys/js_sys/wasm_bindgen
    └── *.rs       # Apply systems (drain pending), emit events to JS
```

## Adding a New Component — 4-File Rust Checklist

### Step 1: `engine/src/core/<component>.rs`

```rust
use bevy::prelude::*;
use serde::{Deserialize, Serialize};

/// The component itself
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
pub struct MyComponent {
    pub value: f32,
    pub enabled: bool,
}

impl Default for MyComponent {
    fn default() -> Self {
        Self { value: 1.0, enabled: true }
    }
}
```

Then add `pub mod my_component;` in `engine/src/core/mod.rs`.

### Step 2: `engine/src/core/object_changes/<component>.rs`

All commands that set, switch or remove a component share ONE queue, and one system applies them in
the order sent. A queue and a system per command have no order (`rules/gotchas-engine.md`, #10832).

```rust
/// Every way in which commands change it.
#[derive(Debug, Clone)]
pub enum MyComponentChange {
    Set(MyComponent),
    Remove,
}

impl ApplyToObject for MyComponentChange {
    fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied> {
        // `object` is as all earlier changes left it, also those of this frame.
        let old = object.take::<MyComponent>();
        let new = match self {
            Self::Set(data) => { object.insert(data.clone()); Some(data) }
            Self::Remove => None,
        };
        let undo = (old.is_some() || new.is_some()).then(|| UndoableAction::MyComponentChange {
            entity_id: entity_id.into(), old, new: new.clone(),
        });
        Some(Applied { undo, report: ComponentResync::MyComponent { entity_id: entity_id.into(), data: new } })
    }

    #[cfg(test)]
    fn samples() -> super::tests::Samples { /* two ways to set it, one to remove it */ }
}
```

Then one line in the table in `object_changes/mod.rs`: `MyComponent(MyComponentChange),`. The tests in
`object_changes/tests.rs` run the samples in every order, with undo and redo. Write component data
only: materials and meshes follow in a `Changed<T>` system.

### Step 3: `engine/src/core/commands/<domain>.rs`

```rust
"set_my_component" => handle_set_my_component(payload),

fn handle_set_my_component(payload: serde_json::Value) -> super::CommandResult {
    let data: SetMyComponentPayload = serde_json::from_value(payload)
        .map_err(|e| format!("Invalid set_my_component payload: {}", e))?;
    change_object(data.entity_id, MyComponentChange::Set(MyComponent { value: data.value, enabled: data.enabled }))
}
```

### Step 4: `engine/src/bridge/component_resync.rs`

Map the new `ComponentResync::MyComponent` to its event, and write the emit function in `events.rs`.
`bridge/<domain>.rs` needs a system only to report the selected object.

## Adding a New Component — 4-File Web Checklist

### Step 5: `web/src/stores/slices/<domain>Slice.ts`

```typescript
export interface MyComponentSlice {
  myComponentMap: Record<string, MyComponentData>;
  setMyComponentData: (entityId: string, data: MyComponentData) => void;
  clearMyComponentData: (entityId: string) => void;
}

export const createMyComponentSlice: StateCreator<EditorStore, [], [], MyComponentSlice> = (set) => ({
  myComponentMap: {},
  setMyComponentData: (entityId, data) =>
    set(state => ({ myComponentMap: { ...state.myComponentMap, [entityId]: data } })),
  clearMyComponentData: (entityId) =>
    set(state => {
      const { [entityId]: _, ...rest } = state.myComponentMap;
      return { myComponentMap: rest };
    }),
});
```

Re-export from `slices/index.ts`.

### Step 6: `web/src/hooks/events/<domain>Events.ts`

```typescript
export function handleMyComponentEvent(
  event: EngineEvent,
  store: EditorStore,
): void {
  if (event.type === 'MY_COMPONENT_CHANGED') {
    store.setMyComponentData(event.entityId, {
      value: event.value,
      enabled: event.enabled,
    });
  }
}
```

Register in `useEngineEvents.ts`.

### Step 7: `web/src/lib/chat/handlers/<domain>Handlers.ts`

```typescript
import { z } from 'zod';
import type { ToolHandler } from './types';
import { zEntityId, parseArgs } from './types';

export const myDomainHandlers: Record<string, ToolHandler> = {
  set_my_component: async (args, { dispatchCommand }) => {
    const p = parseArgs(
      z.object({
        entityId: zEntityId,
        value: z.number().default(1.0),
        enabled: z.boolean().default(true),
      }),
      args,
    );
    if (p.error) return p.error;

    dispatchCommand('set_my_component', p.data);
    return { success: true, message: `Updated my component on ${p.data.entityId}` };
  },
};
```

### Step 8: `web/src/components/editor/<MyInspector>.tsx`

```tsx
export function MyInspector({ entityId }: { entityId: string }) {
  const data = useEditorStore(s => s.myComponentMap[entityId]);
  const dispatch = useEditorStore(s => s.dispatchCommand);

  if (!data) return null;

  return (
    <div className="space-y-3 p-3">
      <h3 className="text-xs font-semibold uppercase text-zinc-400">My Component</h3>
      {/* Inspector fields */}
    </div>
  );
}
```

## Entity Lifecycle

```
Spawn:   pending queue → apply_spawn_requests() → entity.insert(components) → emit_entity_spawned()
Select:  SelectionChangedEvent → emit_selection_changed() → JS → store.setSelection()
Delete:  pending queue → apply_delete_requests() → entity.despawn() → emit_entity_deleted()
Undo:    history.pop() → spawn_from_snapshot(snap) → entity re-created at snap state
```

## Command Dispatch Chain (Full Path)

```
JS: dispatchCommand('set_material', { entityId, color })
  → web/src/stores: store action
  → WASM: handle_command('{"type":"set_material","entityId":"...","color":"..."}')
  → engine/src/core/commands/material.rs: dispatch() match arm
  → queue_material_update_from_bridge(MaterialRequest { ... })
  → engine/src/core/pending/material.rs: thread-local push
  → [next Bevy frame]
  → engine/src/bridge/material.rs: apply_material_updates() system
  → drain_material_queue() → ECS component update
  → engine/src/bridge/events.rs: emit_material_changed()
  → JS callback → useEngineEvents → materialEvents handler
  → Zustand set() → React re-render
```

## Event Emission (Rust → JS)

```rust
// engine/src/bridge/events.rs
pub fn emit_my_component_changed(entity_id: &str, value: f32, enabled: bool) {
    emit_event(&serde_json::json!({
        "type": "MY_COMPONENT_CHANGED",
        "entityId": entity_id,
        "value": value,
        "enabled": enabled,
    }));
}
```

## Supporting Files for Undo/Redo

When the component is user-facing and state changes should be undoable:

- `engine/src/core/history.rs` — Add `UndoableAction::MyComponentChange { before: EntitySnapshot, after: EntitySnapshot }`
- `engine/src/core/entity_factory.rs` — Add arm in `spawn_from_snapshot` if component carries data needed to recreate the entity
- `engine/src/core/engine_mode.rs` — Add field to `snapshot_scene` query if component should be saved in scene snapshots

## ECS System Limits (Bevy 0.19)

| Limit | Value | Workaround |
|-------|-------|-----------|
| Query tuple params | 15 | Split into separate `Query<>` params |
| System params total | 16 | Merge related queries |
| `add_systems` tuple | ~20 | Split into multiple `add_systems` calls |
| Query conflict (B0001) | `&T` + `&mut T` | Use `ParamSet<(Query<...>, Query<...>)>` |
| Resource conflict (B0002) | `Res<T>` + `ResMut<T>` | Use only `ResMut<T>` |

## Feature Gating

```rust
// WebGPU-only code (GPU particles, etc.)
#[cfg(feature = "webgpu")]
pub fn register_gpu_systems(app: &mut App) { ... }

// Editor-only systems (stripped for exported games)
// Gate the REGISTRATION, not the function definition:
#[cfg(not(feature = "runtime"))]
app.add_systems(Update, my_editor_only_system);
```
