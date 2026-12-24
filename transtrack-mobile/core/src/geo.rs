//! Distances and positions along a line of [lat, lon] points.
pub type Point = [f64; 2];
const EARTH: f64 = 6_371_000.0;

/// Metres between two points. Flat-earth is accurate enough at the size of Hungary.
pub fn metres(a: Point, b: Point) -> f64 {
    let x = (b[1] - a[1]).to_radians() * ((a[0] + b[0]) / 2.0).to_radians().cos();
    let y = (b[0] - a[0]).to_radians();
    x.hypot(y) * EARTH
}

pub fn cumulative(line: &[Point]) -> Vec<f64> {
    let mut sum = 0.0;
    let mut out = Vec::with_capacity(line.len());
    out.push(0.0);
    for w in line.windows(2) {
        sum += metres(w[0], w[1]);
        out.push(sum);
    }
    out
}

/// Where a point falls on a line, looking only from `min` metres on: (metres from the start, metres off the line).
pub fn project(line: &[Point], cum: &[f64], p: Point, min: f64) -> (f64, f64) {
    let mut best = (min, f64::INFINITY);
    let kx = p[0].to_radians().cos();
    for i in 1..line.len() {
        if cum[i] < min {
            continue;
        }
        let (a, b) = (line[i - 1], line[i]);
        let (dx, dy) = ((b[1] - a[1]) * kx, b[0] - a[0]);
        let len = dx * dx + dy * dy;
        let k = if len > 0.0 { (((p[1] - a[1]) * kx * dx + (p[0] - a[0]) * dy) / len).clamp(0.0, 1.0) } else { 0.0 };
        let off = metres(p, [a[0] + dy * k, a[1] + (b[1] - a[1]) * k]);
        let at = cum[i - 1] + (cum[i] - cum[i - 1]) * k;
        if off < best.1 - 0.5 && at >= min {
            best = (at, off);
        }
    }
    best
}

/// Distances of the stops along the line, always in travel order.
pub fn stop_distances(line: &[Point], cum: &[f64], stops: impl Iterator<Item = Point>) -> Vec<f64> {
    let mut min = 0.0;
    stops
        .map(|s| {
            let (at, off) = project(line, cum, s, min);
            if off < 500.0 {
                min = at;
            }
            min
        })
        .collect()
}

/// The point at a distance along the line, with the direction of travel in degrees.
pub fn point_at(line: &[Point], cum: &[f64], at: f64) -> (Point, f64) {
    let i = cum.partition_point(|&c| c < at).clamp(1, line.len() - 1);
    let (a, b, span) = (line[i - 1], line[i], cum[i] - cum[i - 1]);
    let k = if span > 0.0 { ((at - cum[i - 1]) / span).clamp(0.0, 1.0) } else { 0.0 };
    let heading = ((b[1] - a[1]) * a[0].to_radians().cos()).atan2(b[0] - a[0]).to_degrees().rem_euclid(360.0);
    ([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], heading.round())
}

/// Google encoded polyline.
pub fn decode_polyline(text: &str) -> Vec<Point> {
    let mut bytes = text.bytes();
    let mut next = || -> Option<i64> {
        let (mut shift, mut result) = (0, 0i64);
        loop {
            let b = i64::from(bytes.next()?) - 63;
            result |= (b & 31) << shift;
            shift += 5;
            if b < 32 || shift > 40 {
                break;
            }
        }
        Some(if result & 1 == 1 { !(result >> 1) } else { result >> 1 })
    };
    let (mut lat, mut lon) = (0, 0);
    let mut out = Vec::new();
    while let (Some(a), Some(b)) = (next(), next()) {
        lat += a;
        lon += b;
        out.push([lat as f64 / 1e5, lon as f64 / 1e5]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn polyline_reference_example() {
        assert_eq!(decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@"), vec![[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
        assert!(decode_polyline("_p~iF~").is_empty());
    }

    #[test]
    fn along_a_line() {
        let line = [[47.0, 19.0], [47.0, 19.1], [47.1, 19.1]];
        let cum = cumulative(&line);
        assert!((cum[1] - 7583.0).abs() < 10.0);
        assert!((project(&line, &cum, [47.001, 19.05], 0.0).0 - cum[1] / 2.0).abs() < 5.0);
        assert_eq!(point_at(&line, &cum, cum[1] / 2.0).1, 90.0);
        let d = stop_distances(&line, &cum, line.iter().copied());
        assert!((d[2] - cum[2]).abs() < 1.0);
    }
}
