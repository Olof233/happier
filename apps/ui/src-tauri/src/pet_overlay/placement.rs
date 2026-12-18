use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DesktopPetOverlayAnchor {
    BottomRight,
    BottomLeft,
    TopRight,
    TopLeft,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Size {
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayPosition {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayMonitorRect {
    pub id: String,
    pub rect: Rect,
}

pub(crate) const PET_OVERLAY_PARK_OFFSCREEN_DISTANCE_PX: f64 = 10_000.0;
pub(crate) const PET_OVERLAY_DRAG_OFFSET_LIMIT_PX: f64 = 4_096.0;

pub(crate) fn clamp(value: f64, min: f64, max: f64) -> f64 {
    if max < min {
        return min;
    }
    value.max(min).min(max)
}

pub(crate) fn sanitize_offset(value: f64) -> f64 {
    if value.is_finite() {
        value
    } else {
        0.0
    }
}

pub(crate) fn resolve_pet_overlay_placement(
    monitor: Rect,
    window: Size,
    anchor: DesktopPetOverlayAnchor,
    offset_x: f64,
    offset_y: f64,
    padding: f64,
) -> DesktopPetOverlayPosition {
    let padding = sanitize_offset(padding).max(0.0);
    let min_x = monitor.x + padding;
    let min_y = monitor.y + padding;
    let max_x = monitor.x + monitor.width - window.width - padding;
    let max_y = monitor.y + monitor.height - window.height - padding;

    let base_x = match anchor {
        DesktopPetOverlayAnchor::BottomRight | DesktopPetOverlayAnchor::TopRight => max_x,
        DesktopPetOverlayAnchor::BottomLeft | DesktopPetOverlayAnchor::TopLeft => min_x,
    };
    let base_y = match anchor {
        DesktopPetOverlayAnchor::BottomRight | DesktopPetOverlayAnchor::BottomLeft => max_y,
        DesktopPetOverlayAnchor::TopRight | DesktopPetOverlayAnchor::TopLeft => min_y,
    };

    DesktopPetOverlayPosition {
        x: clamp(base_x + sanitize_offset(offset_x), min_x, max_x),
        y: clamp(base_y + sanitize_offset(offset_y), min_y, max_y),
    }
}

fn point_inside_rect(x: f64, y: f64, rect: Rect) -> bool {
    x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
}

fn distance_from_point_to_rect(x: f64, y: f64, rect: Rect) -> f64 {
    let closest_x = clamp(x, rect.x, rect.x + rect.width);
    let closest_y = clamp(y, rect.y, rect.y + rect.height);
    (x - closest_x).hypot(y - closest_y)
}

pub(crate) fn resolve_pet_overlay_monitor_for_position<'a>(
    monitors: &'a [DesktopPetOverlayMonitorRect],
    preferred_monitor_id: Option<&str>,
    position: DesktopPetOverlayPosition,
    window: Size,
) -> Option<&'a DesktopPetOverlayMonitorRect> {
    if monitors.is_empty() {
        return None;
    }

    let center_x = position.x + (window.width / 2.0);
    let center_y = position.y + (window.height / 2.0);
    if let Some(monitor) = monitors
        .iter()
        .find(|monitor| point_inside_rect(center_x, center_y, monitor.rect))
    {
        return Some(monitor);
    }

    if let Some(preferred_monitor_id) = preferred_monitor_id {
        if let Some(monitor) = monitors
            .iter()
            .find(|monitor| monitor.id == preferred_monitor_id)
        {
            return Some(monitor);
        }
    }

    monitors.iter().min_by(|left, right| {
        distance_from_point_to_rect(center_x, center_y, left.rect)
            .partial_cmp(&distance_from_point_to_rect(center_x, center_y, right.rect))
            .unwrap_or(std::cmp::Ordering::Equal)
    })
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayDisplayRecovery {
    pub(crate) position: DesktopPetOverlayPosition,
    pub(crate) monitor_id: String,
    pub(crate) monitor_rect: Rect,
    pub(crate) moved: bool,
}

fn sanitize_window_rect(window: Rect) -> Rect {
    Rect {
        x: window.x,
        y: window.y,
        width: if window.width.is_finite() && window.width > 0.0 {
            window.width
        } else {
            1.0
        },
        height: if window.height.is_finite() && window.height > 0.0 {
            window.height
        } else {
            1.0
        },
    }
}

fn is_valid_monitor_rect(rect: Rect) -> bool {
    rect.x.is_finite()
        && rect.y.is_finite()
        && rect.width.is_finite()
        && rect.height.is_finite()
        && rect.width > 0.0
        && rect.height > 0.0
}

fn intersection_area(left: Rect, right: Rect) -> f64 {
    let width = (left.x + left.width).min(right.x + right.width) - left.x.max(right.x);
    let height = (left.y + left.height).min(right.y + right.height) - left.y.max(right.y);
    if width > 0.0 && height > 0.0 {
        width * height
    } else {
        0.0
    }
}

fn clamp_position_to_monitor(
    saved: DesktopPetOverlayPosition,
    window: Rect,
    monitor: Rect,
) -> DesktopPetOverlayPosition {
    let max_x = monitor.x + (monitor.width - window.width).max(0.0);
    let max_y = monitor.y + (monitor.height - window.height).max(0.0);
    DesktopPetOverlayPosition {
        x: clamp(saved.x, monitor.x, max_x),
        y: clamp(saved.y, monitor.y, max_y),
    }
}

fn recovery_target_for_visible_window(
    window: Rect,
    monitors: &[DesktopPetOverlayMonitorRect],
    preferred_monitor_id: Option<&str>,
) -> Option<DesktopPetOverlayMonitorRect> {
    let intersecting: Vec<&DesktopPetOverlayMonitorRect> = monitors
        .iter()
        .filter(|monitor| intersection_area(window, monitor.rect) > 0.0)
        .collect();
    if intersecting.is_empty() {
        return None;
    }
    if let Some(preferred_monitor_id) = preferred_monitor_id {
        if let Some(monitor) = intersecting
            .iter()
            .find(|monitor| monitor.id == preferred_monitor_id)
        {
            return Some((*monitor).clone());
        }
    }
    intersecting
        .into_iter()
        .max_by(|left, right| {
            intersection_area(window, left.rect)
                .partial_cmp(&intersection_area(window, right.rect))
                .unwrap_or(std::cmp::Ordering::Equal)
        })
        .cloned()
}

pub(crate) fn resolve_pet_overlay_display_recovery(
    window: Rect,
    monitors: &[DesktopPetOverlayMonitorRect],
    preferred_monitor_id: Option<&str>,
) -> Option<DesktopPetOverlayDisplayRecovery> {
    let valid_monitors: Vec<DesktopPetOverlayMonitorRect> = monitors
        .iter()
        .filter(|monitor| is_valid_monitor_rect(monitor.rect))
        .cloned()
        .collect();
    if valid_monitors.is_empty() {
        return None;
    }

    let window = sanitize_window_rect(window);
    let saved = DesktopPetOverlayPosition {
        x: window.x,
        y: window.y,
    };

    if !window.x.is_finite() || !window.y.is_finite() {
        let target = preferred_monitor_id
            .and_then(|preferred| {
                valid_monitors
                    .iter()
                    .find(|monitor| monitor.id == preferred)
            })
            .unwrap_or(&valid_monitors[0]);
        let position = clamp_position_to_monitor(
            DesktopPetOverlayPosition {
                x: target.rect.x,
                y: target.rect.y,
            },
            window,
            target.rect,
        );
        return Some(DesktopPetOverlayDisplayRecovery {
            position,
            monitor_id: target.id.clone(),
            monitor_rect: target.rect,
            moved: true,
        });
    }

    if let Some(target) =
        recovery_target_for_visible_window(window, &valid_monitors, preferred_monitor_id)
    {
        return Some(DesktopPetOverlayDisplayRecovery {
            position: saved,
            monitor_id: target.id,
            monitor_rect: target.rect,
            moved: false,
        });
    }

    let target = preferred_monitor_id
        .and_then(|preferred| {
            valid_monitors
                .iter()
                .find(|monitor| monitor.id == preferred)
        })
        .or_else(|| {
            valid_monitors.iter().min_by(|left, right| {
                let left_position = clamp_position_to_monitor(saved, window, left.rect);
                let right_position = clamp_position_to_monitor(saved, window, right.rect);
                let left_distance = (left_position.x - saved.x).hypot(left_position.y - saved.y);
                let right_distance =
                    (right_position.x - saved.x).hypot(right_position.y - saved.y);
                left_distance
                    .partial_cmp(&right_distance)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
        })
        .unwrap_or(&valid_monitors[0]);
    let position = clamp_position_to_monitor(saved, window, target.rect);

    Some(DesktopPetOverlayDisplayRecovery {
        position,
        monitor_id: target.id.clone(),
        monitor_rect: target.rect,
        moved: (position.x - saved.x).abs() > f64::EPSILON
            || (position.y - saved.y).abs() > f64::EPSILON,
    })
}

pub(crate) fn resolve_pet_overlay_offset_from_position(
    monitor: Rect,
    window: Size,
    anchor: DesktopPetOverlayAnchor,
    position: DesktopPetOverlayPosition,
    padding: f64,
) -> DesktopPetOverlayPosition {
    let padding = sanitize_offset(padding).max(0.0);
    let min_x = monitor.x + padding;
    let min_y = monitor.y + padding;
    let max_x = monitor.x + monitor.width - window.width - padding;
    let max_y = monitor.y + monitor.height - window.height - padding;

    let base_x = match anchor {
        DesktopPetOverlayAnchor::BottomRight | DesktopPetOverlayAnchor::TopRight => max_x,
        DesktopPetOverlayAnchor::BottomLeft | DesktopPetOverlayAnchor::TopLeft => min_x,
    };
    let base_y = match anchor {
        DesktopPetOverlayAnchor::BottomRight | DesktopPetOverlayAnchor::BottomLeft => max_y,
        DesktopPetOverlayAnchor::TopRight | DesktopPetOverlayAnchor::TopLeft => min_y,
    };

    normalize_pet_overlay_drag_offset(
        monitor,
        window,
        anchor,
        position.x - base_x,
        position.y - base_y,
        padding,
    )
}

pub(crate) fn normalize_pet_overlay_drag_offset(
    monitor: Rect,
    window: Size,
    anchor: DesktopPetOverlayAnchor,
    offset_x: f64,
    offset_y: f64,
    padding: f64,
) -> DesktopPetOverlayPosition {
    let padding = sanitize_offset(padding).max(0.0);
    let min_x = monitor.x + padding;
    let min_y = monitor.y + padding;
    let max_x = monitor.x + monitor.width - window.width - padding;
    let max_y = monitor.y + monitor.height - window.height - padding;

    let (min_offset_x, max_offset_x) = match anchor {
        DesktopPetOverlayAnchor::BottomRight | DesktopPetOverlayAnchor::TopRight => {
            (min_x - max_x, 0.0)
        }
        DesktopPetOverlayAnchor::BottomLeft | DesktopPetOverlayAnchor::TopLeft => {
            (0.0, max_x - min_x)
        }
    };
    let (min_offset_y, max_offset_y) = match anchor {
        DesktopPetOverlayAnchor::BottomRight | DesktopPetOverlayAnchor::BottomLeft => {
            (min_y - max_y, 0.0)
        }
        DesktopPetOverlayAnchor::TopRight | DesktopPetOverlayAnchor::TopLeft => {
            (0.0, max_y - min_y)
        }
    };

    DesktopPetOverlayPosition {
        x: clamp(sanitize_offset(offset_x), min_offset_x, max_offset_x),
        y: clamp(sanitize_offset(offset_y), min_offset_y, max_offset_y),
    }
}

pub(crate) fn resolve_pet_overlay_parking_position(monitor: Rect) -> DesktopPetOverlayPosition {
    let base_x = if monitor.width > 0.0 {
        monitor.x + monitor.width
    } else {
        monitor.x
    };
    let base_y = if monitor.height > 0.0 {
        monitor.y + monitor.height
    } else {
        monitor.y
    };

    DesktopPetOverlayPosition {
        x: base_x + PET_OVERLAY_PARK_OFFSCREEN_DISTANCE_PX,
        y: base_y + PET_OVERLAY_PARK_OFFSCREEN_DISTANCE_PX,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placement_clamps_drag_offset_to_visible_monitor_bounds() {
        let placement = resolve_pet_overlay_placement(
            Rect {
                x: 100.0,
                y: 50.0,
                width: 640.0,
                height: 480.0,
            },
            Size {
                width: 192.0,
                height: 208.0,
            },
            DesktopPetOverlayAnchor::BottomRight,
            10_000.0,
            10_000.0,
            12.0,
        );

        assert_eq!(placement, DesktopPetOverlayPosition { x: 536.0, y: 310.0 },);
    }

    #[test]
    fn drag_offset_normalization_recovers_from_a_saturated_right_edge_offset() {
        let monitor = Rect {
            x: 100.0,
            y: 50.0,
            width: 640.0,
            height: 480.0,
        };
        let window = Size {
            width: 192.0,
            height: 208.0,
        };
        let padding = 12.0;
        let normalized = normalize_pet_overlay_drag_offset(
            monitor,
            window,
            DesktopPetOverlayAnchor::BottomRight,
            4_096.0,
            0.0,
            padding,
        );
        let placement = resolve_pet_overlay_placement(
            monitor,
            window,
            DesktopPetOverlayAnchor::BottomRight,
            normalized.x - 40.0,
            normalized.y,
            padding,
        );

        assert_eq!(normalized, DesktopPetOverlayPosition { x: 0.0, y: 0.0 });
        assert_eq!(placement.x, 496.0);
    }

    #[test]
    fn parking_position_is_far_outside_the_monitor_bottom_right() {
        let parking = resolve_pet_overlay_parking_position(Rect {
            x: -120.0,
            y: 40.0,
            width: 800.0,
            height: 600.0,
        });

        assert_eq!(
            parking,
            DesktopPetOverlayPosition {
                x: 10_680.0,
                y: 10_640.0,
            },
        );
    }

    #[test]
    fn drag_target_monitor_switches_when_window_center_crosses_display_boundary() {
        let monitors = vec![
            DesktopPetOverlayMonitorRect {
                id: "left".to_string(),
                rect: Rect {
                    x: 0.0,
                    y: 0.0,
                    width: 800.0,
                    height: 600.0,
                },
            },
            DesktopPetOverlayMonitorRect {
                id: "right".to_string(),
                rect: Rect {
                    x: 800.0,
                    y: 0.0,
                    width: 800.0,
                    height: 600.0,
                },
            },
        ];

        let target = resolve_pet_overlay_monitor_for_position(
            &monitors,
            Some("left"),
            DesktopPetOverlayPosition { x: 848.0, y: 380.0 },
            Size {
                width: 100.0,
                height: 100.0,
            },
        )
        .expect("target monitor");

        assert_eq!(target.id, "right");
    }

    fn monitor(id: &str, x: f64, y: f64, width: f64, height: f64) -> DesktopPetOverlayMonitorRect {
        DesktopPetOverlayMonitorRect {
            id: id.to_string(),
            rect: Rect { x, y, width, height },
        }
    }

    #[test]
    fn display_recovery_moves_a_hot_unplugged_overlay_to_the_nearest_remaining_monitor() {
        let remaining = vec![monitor("left", 0.0, 0.0, 800.0, 600.0)];
        let recovered = resolve_pet_overlay_display_recovery(
            Rect {
                x: 820.0,
                y: 380.0,
                width: 100.0,
                height: 100.0,
            },
            &remaining,
            Some("right"),
        )
        .expect("remaining monitor should recover the overlay");

        assert_eq!(recovered.monitor_id, "left");
        assert_eq!(
            recovered.position,
            DesktopPetOverlayPosition { x: 700.0, y: 380.0 }
        );
        assert!(recovered.moved);
    }

    #[test]
    fn display_recovery_preserves_negative_coordinates_when_the_overlay_is_still_visible() {
        let monitors = vec![
            monitor("left", -800.0, -120.0, 800.0, 600.0),
            monitor("primary", 0.0, 0.0, 1200.0, 800.0),
        ];
        let recovered = resolve_pet_overlay_display_recovery(
            Rect {
                x: -260.0,
                y: 40.0,
                width: 120.0,
                height: 100.0,
            },
            &monitors,
            Some("left"),
        )
        .expect("visible monitor should recover the overlay");

        assert_eq!(recovered.monitor_id, "left");
        assert_eq!(
            recovered.position,
            DesktopPetOverlayPosition { x: -260.0, y: 40.0 }
        );
        assert!(!recovered.moved);
    }

    #[test]
    fn display_recovery_preserves_a_partially_visible_overlay_after_monitor_resize() {
        let monitors = vec![monitor("main", 0.0, 0.0, 640.0, 480.0)];
        let recovered = resolve_pet_overlay_display_recovery(
            Rect {
                x: 590.0,
                y: 430.0,
                width: 120.0,
                height: 100.0,
            },
            &monitors,
            Some("main-resized"),
        )
        .expect("overlapping monitor should preserve the visible partial position");

        assert_eq!(recovered.monitor_id, "main");
        assert_eq!(
            recovered.position,
            DesktopPetOverlayPosition { x: 590.0, y: 430.0 }
        );
        assert!(!recovered.moved);
    }

    #[test]
    fn display_recovery_clamps_a_fully_offscreen_overlay_to_the_changed_remaining_monitor() {
        let monitors = vec![monitor("main", 0.0, 0.0, 640.0, 480.0)];
        let recovered = resolve_pet_overlay_display_recovery(
            Rect {
                x: 2_000.0,
                y: 2_000.0,
                width: 120.0,
                height: 100.0,
            },
            &monitors,
            Some("main"),
        )
        .expect("remaining monitor should recover the overlay");

        assert_eq!(recovered.monitor_id, "main");
        assert_eq!(
            recovered.position,
            DesktopPetOverlayPosition { x: 520.0, y: 380.0 }
        );
        assert!(recovered.moved);
    }

    #[test]
    fn display_recovery_without_monitors_leaves_placement_unchanged() {
        assert_eq!(
            resolve_pet_overlay_display_recovery(
                Rect {
                    x: 20.0,
                    y: 30.0,
                    width: 100.0,
                    height: 100.0,
                },
                &[],
                None,
            ),
            None,
        );
    }

    #[test]
    fn drag_offset_from_absolute_position_preserves_cross_monitor_window_position() {
        let monitor = Rect {
            x: 800.0,
            y: 0.0,
            width: 800.0,
            height: 600.0,
        };
        let window = Size {
            width: 100.0,
            height: 100.0,
        };

        let offset = resolve_pet_overlay_offset_from_position(
            monitor,
            window,
            DesktopPetOverlayAnchor::BottomRight,
            DesktopPetOverlayPosition { x: 848.0, y: 380.0 },
            12.0,
        );
        let position = resolve_pet_overlay_placement(
            monitor,
            window,
            DesktopPetOverlayAnchor::BottomRight,
            offset.x,
            offset.y,
            12.0,
        );

        assert_eq!(position, DesktopPetOverlayPosition { x: 848.0, y: 380.0 });
    }
}
