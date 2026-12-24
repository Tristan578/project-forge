//! What a health bar shows: the health of the player while a game runs.
//!
//! Health changes in Play without a `GAME_COMPONENT_CHANGED`, which is for edits. The bridge
//! only sends on what [`PlayerHealthMirror`] returns, because native tests never compile it.

use super::entity_id::EntityId;
use super::game_components::{GameComponentData, GameComponents};

/// Current and highest health.
pub type Health = (f32, f32);

/// The health of the player, which is the character that input moves. With several of them it is
/// the one whose id comes first, so that a bar does not jump between them.
pub fn player_health<'a>(entities: impl Iterator<Item = (&'a EntityId, &'a GameComponents)>) -> Option<Health> {
    entities
        .filter(|(_, components)| components.has("character_controller"))
        .filter_map(|(id, components)| match components.get("health") {
            Some(GameComponentData::Health(health)) => Some((&id.0, (health.current_hp, health.max_hp))),
            _ => None,
        })
        .min_by_key(|(id, _)| *id)
        .map(|(_, health)| health)
}

/// Turns the health of each frame into the changes that JS has to hear of.
#[derive(Debug, Default)]
pub struct PlayerHealthMirror {
    prev: Option<Health>,
}

impl PlayerHealthMirror {
    /// `None` is no news. `Some(None)` is the end of the game, so that the next one starts with
    /// nothing of this one. A player who is gone has no health left.
    pub fn observe(&mut self, play_active: bool, current: Option<Health>) -> Option<Option<Health>> {
        let next = if play_active { current.or(self.prev.map(|(_, max)| (0.0, max))) } else { None };
        // By bits, because NaN would be news in every frame.
        let bits = |health: Option<Health>| health.map(|(now, max)| (now.to_bits(), max.to_bits()));
        if bits(next) == bits(self.prev) {
            return None;
        }
        self.prev = next;
        Some(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::game_components::{CharacterControllerData, HealthData};

    fn entity(id: &str, health: Option<f32>, is_character: bool) -> (EntityId, GameComponents) {
        let mut components = GameComponents { components: Vec::new() };
        if let Some(current_hp) = health {
            components.add(GameComponentData::Health(HealthData { max_hp: 50.0, current_hp, ..HealthData::default() }));
        }
        if is_character {
            components.add(GameComponentData::CharacterController(CharacterControllerData::default()));
        }
        (EntityId(id.to_string()), components)
    }

    fn of(entities: &[(EntityId, GameComponents)]) -> Option<Health> {
        player_health(entities.iter().map(|(id, components)| (id, components)))
    }

    #[test]
    fn it_is_the_health_of_the_character_and_not_of_an_enemy() {
        let enemy = entity("a", Some(1.0), false);
        assert_eq!(of(&[enemy.clone(), entity("c", Some(20.0), true), entity("b", Some(30.0), true)]), Some((30.0, 50.0)));
        assert_eq!(of(&[enemy, entity("c", None, true)]), None);
    }

    #[test]
    fn only_changes_are_news_and_each_game_starts_over() {
        let mut mirror = PlayerHealthMirror::default();
        assert_eq!(mirror.observe(false, Some((50.0, 50.0))), None);
        assert_eq!(mirror.observe(true, Some((50.0, 50.0))), Some(Some((50.0, 50.0))));
        assert_eq!(mirror.observe(true, Some((50.0, 50.0))), None);
        assert_eq!(mirror.observe(true, Some((20.0, 50.0))), Some(Some((20.0, 50.0))));
        assert_eq!(mirror.observe(true, None), Some(Some((0.0, 50.0))), "the player is gone");
        assert_eq!(mirror.observe(true, None), None);
        assert_eq!(mirror.observe(false, Some((50.0, 50.0))), Some(None));
        assert_eq!(mirror.observe(false, None), None);
        assert_eq!(mirror.observe(true, Some((50.0, 50.0))), Some(Some((50.0, 50.0))));
    }

    #[test]
    fn a_game_without_a_player_and_a_broken_number_stay_quiet() {
        let mut mirror = PlayerHealthMirror::default();
        assert_eq!(mirror.observe(true, None), None);
        assert!(mirror.observe(true, Some((f32::NAN, 50.0))).is_some());
        assert!(mirror.observe(true, Some((f32::NAN, 50.0))).is_none());
    }
}
