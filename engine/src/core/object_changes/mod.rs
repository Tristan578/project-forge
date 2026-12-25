//! Changes to the components of an object, in the order in which they were sent (#10832).
//!
//! Setting, switching and removing a component used to have a queue and a system each. Nothing
//! said which of the systems ran first, and each wrote through `Commands`, so none saw what
//! another had done in the same frame: "remove, then set" could end with nothing, and undo
//! remembered the wrong state.
//!
//! Here all of them share one queue, and one system writes each change into the world before it
//! looks at the next. So the last one counts, and every change starts from what the one before it
//! made, without any component having to care for that.
//!
//! To add a component: a type with [`ApplyToObject`], and a line in [`object_changes!`]. The tests
//! in `tests.rs` then run its samples with those of all others.

use bevy::prelude::*;

use super::component_resync::ComponentResync;
use super::history::UndoableAction;

mod audio;
mod game_components;
mod particles;
mod queue;
mod script;
#[cfg(test)]
mod tests;

pub use audio::{AudioChange, AudioPatch};
pub use game_components::GameComponentChange;
pub use particles::ParticleEffectChange;
pub use queue::{
    apply_object_changes, change_object, forget_waiting_changes, has_object_changes, ObjectChangeSet, QueuedObjectChange, WAIT_FRAMES,
};
pub use script::ScriptChange;

/// What a change did. A change that did nothing gives `None` instead.
pub struct Applied {
    /// Nothing for a change that is no step of its own, such as switching an effect off.
    pub undo: Option<UndoableAction>,
    /// The state afterwards, for the browser.
    pub report: ComponentResync,
}

/// One change to one component.
pub trait ApplyToObject {
    /// Why published games ignore this change. Most components can change there.
    const EDITOR_ONLY: Option<&'static str> = None;

    /// `object` is as all earlier changes left it, also those of this frame.
    fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied>;

    /// For the tests that all components share.
    #[cfg(test)]
    fn samples() -> tests::Samples;
}

macro_rules! object_changes {
    ($($component:ident($change:ty),)+) => {
        /// A change to any component that has its place here.
        #[derive(Debug, Clone)]
        pub enum ObjectChange {
            $($component($change),)+
        }

        $(impl From<$change> for ObjectChange {
            fn from(change: $change) -> Self {
                Self::$component(change)
            }
        })+

        impl ObjectChange {
            fn component(&self) -> &'static str {
                match self {
                    $(Self::$component(_) => stringify!($component),)+
                }
            }

            fn apply_to(self, entity_id: &str, object: &mut EntityWorldMut) -> Option<Applied> {
                match self {
                    $(Self::$component(change) => {
                        if let (true, Some(reason)) = (cfg!(feature = "runtime"), <$change as ApplyToObject>::EDITOR_ONLY) {
                            tracing::debug!("{} of '{entity_id}' did not change: {reason}", stringify!($component));
                            return None;
                        }
                        change.apply_to(entity_id, object)
                    })+
                }
            }
        }

        /// Of every component that can change in this build.
        #[cfg(test)]
        fn all_samples() -> Vec<(&'static str, tests::Samples)> {
            [$((stringify!($component), <$change as ApplyToObject>::EDITOR_ONLY, <$change as ApplyToObject>::samples()),)+]
                .into_iter()
                .filter(|(_, editor_only, _)| !(cfg!(feature = "runtime") && editor_only.is_some()))
                .map(|(component, _, samples)| (component, samples))
                .collect()
        }

        #[cfg(test)]
        fn editor_only() -> Vec<(&'static str, tests::Samples)> {
            [$((stringify!($component), <$change as ApplyToObject>::EDITOR_ONLY, <$change as ApplyToObject>::samples()),)+]
                .into_iter()
                .filter_map(|(component, reason, samples)| reason.map(|_| (component, samples)))
                .collect()
        }
    };
}

object_changes! {
    Script(ScriptChange),
    Audio(AudioChange),
    Particles(ParticleEffectChange),
    GameComponents(GameComponentChange),
}
