//! Lighting system for per-entity light property editing.
//!
//! Provides `LightData` — a serializable component covering PointLight,
//! DirectionalLight, and SpotLight properties that can be edited via the
//! bridge and synced back to the actual Bevy light components.

use bevy::prelude::*;
use serde::{Serialize, Deserialize};

use super::quality::QualitySettings;

/// Light type discriminator.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LightType {
    Point,
    Directional,
    Spot,
}

/// Serializable light properties for bridge communication.
/// Covers all three Bevy light types in a single component.
#[derive(Component, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightData {
    pub light_type: LightType,
    pub color: [f32; 3],
    pub intensity: f32,
    pub shadows_enabled: bool,
    pub shadow_depth_bias: f32,
    pub shadow_normal_bias: f32,

    // Point/Spot specific
    pub range: f32,
    pub radius: f32,

    // Spot specific
    pub inner_angle: f32,
    pub outer_angle: f32,
}

impl LightData {
    /// Default properties for a PointLight.
    pub fn point() -> Self {
        Self {
            light_type: LightType::Point,
            color: [1.0, 1.0, 1.0],
            intensity: 100_000.0,
            shadows_enabled: false,
            shadow_depth_bias: 0.08,
            shadow_normal_bias: 0.6,
            range: 20.0,
            radius: 0.0,
            inner_angle: 0.0,
            outer_angle: std::f32::consts::FRAC_PI_4,
        }
    }

    /// Default properties for a DirectionalLight.
    pub fn directional() -> Self {
        Self {
            light_type: LightType::Directional,
            color: [1.0, 1.0, 1.0],
            intensity: 10_000.0,
            shadows_enabled: true,
            shadow_depth_bias: 0.02,
            shadow_normal_bias: 1.8,
            range: 20.0,
            radius: 0.0,
            inner_angle: 0.0,
            outer_angle: std::f32::consts::FRAC_PI_4,
        }
    }

    /// Default properties for a SpotLight.
    pub fn spot() -> Self {
        Self {
            light_type: LightType::Spot,
            color: [1.0, 1.0, 1.0],
            intensity: 100_000.0,
            shadows_enabled: false,
            shadow_depth_bias: 0.02,
            shadow_normal_bias: 1.8,
            range: 20.0,
            radius: 0.0,
            inner_angle: 0.0,
            outer_angle: std::f32::consts::FRAC_PI_4,
        }
    }
}

/// Plugin that registers the light sync system.
pub struct LightingPlugin;

impl Plugin for LightingPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Update, sync_light_data);
    }
}

/// System that applies changes of LightData, and of the quality, to the actual Bevy light components.
fn sync_light_data(
    quality: Res<QualitySettings>,
    mut point_lights: Query<(Ref<LightData>, &mut PointLight)>,
    mut dir_lights: Query<(Ref<LightData>, &mut DirectionalLight), (Without<PointLight>, Without<SpotLight>)>,
    mut spot_lights: Query<(Ref<LightData>, &mut SpotLight), (Without<PointLight>, Without<DirectionalLight>)>,
) {
    let changed = |data: &Ref<LightData>| data.is_changed() || quality.is_changed();
    for (data, mut light) in point_lights.iter_mut().filter(|(data, _)| changed(data)) {
        light.color = Color::linear_rgb(data.color[0], data.color[1], data.color[2]);
        light.intensity = data.intensity;
        light.shadow_maps_enabled = data.shadows_enabled && quality.draws_shadow_of(LightType::Point);
        light.shadow_depth_bias = data.shadow_depth_bias;
        light.shadow_normal_bias = data.shadow_normal_bias;
        light.range = data.range;
        light.radius = data.radius;
    }

    for (data, mut light) in dir_lights.iter_mut().filter(|(data, _)| changed(data)) {
        light.color = Color::linear_rgb(data.color[0], data.color[1], data.color[2]);
        light.illuminance = data.intensity;
        light.shadow_maps_enabled = data.shadows_enabled && quality.draws_shadow_of(LightType::Directional);
        light.shadow_depth_bias = data.shadow_depth_bias;
        light.shadow_normal_bias = data.shadow_normal_bias;
    }

    for (data, mut light) in spot_lights.iter_mut().filter(|(data, _)| changed(data)) {
        light.color = Color::linear_rgb(data.color[0], data.color[1], data.color[2]);
        light.intensity = data.intensity;
        light.shadow_maps_enabled = data.shadows_enabled && quality.draws_shadow_of(LightType::Spot);
        light.shadow_depth_bias = data.shadow_depth_bias;
        light.shadow_normal_bias = data.shadow_normal_bias;
        light.range = data.range;
        light.radius = data.radius;
        light.inner_angle = data.inner_angle;
        light.outer_angle = data.outer_angle;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::quality::QualityPreset::{self, High, Low, Medium, Ultra};

    /// Which lights draw a shadow, in what Bevy renders from: sun, lamp, spot, and one
    /// whose author wants none.
    fn shadows(app: &mut App, lights: [Entity; 4], preset: QualityPreset) -> [bool; 4] {
        app.insert_resource(QualitySettings::from_preset(preset));
        app.update();
        let world = app.world();
        lights.map(|light| {
            world.get::<DirectionalLight>(light).map(|light| light.shadow_maps_enabled)
                .or(world.get::<PointLight>(light).map(|light| light.shadow_maps_enabled))
                .or(world.get::<SpotLight>(light).map(|light| light.shadow_maps_enabled))
                .unwrap()
        })
    }

    #[test]
    fn a_quality_preset_leaves_out_shadows_and_brings_them_back() {
        let mut app = App::new();
        app.init_resource::<QualitySettings>().add_plugins(LightingPlugin);
        let with_shadow = |data: LightData| LightData { shadows_enabled: true, ..data };
        let world = app.world_mut();
        let lights = [
            world.spawn((with_shadow(LightData::directional()), DirectionalLight::default())).id(),
            world.spawn((with_shadow(LightData::point()), PointLight::default())).id(),
            world.spawn((with_shadow(LightData::spot()), SpotLight::default())).id(),
            world.spawn((LightData { shadows_enabled: false, ..LightData::directional() }, DirectionalLight::default())).id(),
        ];
        assert_eq!(shadows(&mut app, lights, High), [true, true, true, false]);
        assert_eq!(shadows(&mut app, lights, Low), [false; 4]);
        assert_eq!(shadows(&mut app, lights, Medium), [true, false, false, false]);
        assert_eq!(shadows(&mut app, lights, Ultra), [true, true, true, false]);
        let kept = lights.map(|light| app.world().get::<LightData>(light).unwrap().shadows_enabled);
        assert_eq!(kept, [true, true, true, false], "the author's own settings do not change");

        // A light that is edited later follows the preset too.
        shadows(&mut app, lights, Low);
        app.world_mut().get_mut::<LightData>(lights[0]).unwrap().intensity = 5.0;
        app.update();
        let sun = app.world().get::<DirectionalLight>(lights[0]).unwrap();
        assert_eq!((sun.illuminance, sun.shadow_maps_enabled), (5.0, false));
    }
}
