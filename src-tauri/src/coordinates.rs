use crate::catalogue::Point;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Unit {
    Degrees,
    Minutes,
    Seconds,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Token {
    Number(f64, Option<Unit>),
    Hemisphere(char),
}

// Latitude comes first unless hemisphere letters say otherwise. Anything that is not clearly a
// pair gives None, so a place name is never mistaken for coordinates.
pub(crate) fn parse(query: &str) -> Option<Point> {
    let query = query.trim();
    let (latitude, longitude) = match query.split_once('@') {
        Some((_, rest)) => from_url(rest)?,
        None => from_text(query)?,
    };
    if latitude.abs() > 90.0 || longitude.abs() > 180.0 {
        return None;
    }
    // Six decimals, as for a clicked point, so converted minutes and seconds carry no float noise.
    let round = |value: f64| (value * 1e6).round() / 1e6 + 0.0;
    Some(Point {
        latitude: round(latitude),
        longitude: round(longitude),
    })
}

// A Google Maps URL holds the view's centre as "@lat,lng,zoom".
fn from_url(rest: &str) -> Option<(f64, f64)> {
    let mut parts = rest.split(',');
    let latitude = parts.next()?.parse().ok()?;
    let longitude = parts.next()?.parse().ok()?;
    Some((latitude, longitude))
}

fn from_text(query: &str) -> Option<(f64, f64)> {
    let tokens = tokenize(query)?;
    let hemispheres: Vec<_> = tokens
        .iter()
        .enumerate()
        .filter_map(|(index, token)| match token {
            Token::Hemisphere(letter) => Some((index, *letter)),
            Token::Number(..) => None,
        })
        .collect();
    let numbers = |range: &[Token]| -> Option<Vec<(f64, Option<Unit>)>> {
        range
            .iter()
            .map(|token| match token {
                Token::Number(value, unit) => Some((*value, *unit)),
                Token::Hemisphere(_) => None,
            })
            .collect()
    };
    match hemispheres[..] {
        [] => {
            let numbers = numbers(&tokens)?;
            let (first, second) = split_unlettered(&numbers)?;
            Some((degrees(first)?, degrees(second)?))
        }
        [(a, first), (b, second)] => {
            let (first_range, second_range) = if a == 0 {
                (&tokens[1..b], &tokens[b + 1..])
            } else if b == tokens.len() - 1 {
                (&tokens[..a], &tokens[a + 1..b])
            } else {
                return None;
            };
            let first = lettered(&numbers(first_range)?, first)?;
            let second = lettered(&numbers(second_range)?, second)?;
            match (first, second) {
                ((true, latitude), (false, longitude)) | ((false, longitude), (true, latitude)) => {
                    Some((latitude, longitude))
                }
                _ => None,
            }
        }
        _ => None,
    }
}

fn tokenize(query: &str) -> Option<Vec<Token>> {
    let mut tokens = Vec::new();
    let mut chars = query.chars().peekable();
    while let Some(c) = chars.next() {
        let unit = match c {
            '°' | 'º' => Some(Unit::Degrees),
            '′' | '’' => Some(Unit::Minutes),
            '\'' if chars.peek() == Some(&'\'') => {
                chars.next();
                Some(Unit::Seconds)
            }
            '\'' => Some(Unit::Minutes),
            '"' | '″' | '”' => Some(Unit::Seconds),
            _ => None,
        };
        if let Some(unit) = unit {
            match tokens.last_mut() {
                Some(Token::Number(_, slot @ None)) => *slot = Some(unit),
                _ => return None,
            }
        } else if c.is_ascii_digit() || matches!(c, '.' | '+' | '-' | '−') {
            let mut number = String::from(if c == '−' { '-' } else { c });
            while let Some(&next) = chars.peek() {
                if !(next.is_ascii_digit() || next == '.') {
                    break;
                }
                number.push(next);
                chars.next();
            }
            tokens.push(Token::Number(number.parse().ok()?, None));
        } else if matches!(c.to_ascii_uppercase(), 'N' | 'S' | 'E' | 'W') {
            // A letter that runs into another, as in "Norwich", is a word rather than a hemisphere.
            if chars.peek().is_some_and(|next| next.is_alphabetic()) {
                return None;
            }
            tokens.push(Token::Hemisphere(c.to_ascii_uppercase()));
        } else if !(c.is_whitespace() || c == ',' || c == ';') {
            return None;
        }
    }
    Some(tokens)
}

type Parts<'a> = &'a [(f64, Option<Unit>)];

// Without letters, the second coordinate starts at the second degrees sign, or is the second of
// two bare numbers.
fn split_unlettered(numbers: Parts) -> Option<(Parts, Parts)> {
    if numbers.iter().all(|(_, unit)| unit.is_none()) {
        return (numbers.len() == 2).then(|| numbers.split_at(1));
    }
    let second = numbers
        .iter()
        .skip(1)
        .position(|(_, unit)| *unit == Some(Unit::Degrees))?
        + 1;
    Some(numbers.split_at(second))
}

// Returns whether the coordinate is a latitude, with its signed value.
fn lettered(parts: Parts, letter: char) -> Option<(bool, f64)> {
    let value = degrees(parts)?;
    if parts.first()?.0.is_sign_negative() {
        return None;
    }
    let sign = if matches!(letter, 'S' | 'W') {
        -1.0
    } else {
        1.0
    };
    Some((matches!(letter, 'N' | 'S'), sign * value))
}

fn degrees(parts: Parts) -> Option<f64> {
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    let order = [Unit::Degrees, Unit::Minutes, Unit::Seconds];
    let mut total = 0.0;
    for (index, &(value, unit)) in parts.iter().enumerate() {
        if unit.is_some_and(|unit| unit != order[index]) {
            return None;
        }
        if index > 0 && !(0.0..60.0).contains(&value) {
            return None;
        }
        // Only the last part may have a fraction, as in 52°18.235'.
        if index < parts.len() - 1 && value.fract() != 0.0 {
            return None;
        }
        total += value.abs() / 60f64.powi(index as i32);
    }
    Some(if parts[0].0.is_sign_negative() {
        -total
    } else {
        total
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(query: &str) -> Option<(f64, f64)> {
        parse(query).map(|point| (point.latitude, point.longitude))
    }

    #[test]
    fn reads_decimal_degrees() {
        assert_eq!(pair("52.303912, 0.284331"), Some((52.303912, 0.284331)));
        assert_eq!(pair("52.303912 0.284331"), Some((52.303912, 0.284331)));
        assert_eq!(pair("  52,0.5 "), Some((52.0, 0.5)));
    }

    #[test]
    fn reads_signs() {
        assert_eq!(pair("-33.96, 25.61"), Some((-33.96, 25.61)));
        assert_eq!(pair("+33.96, -25.61"), Some((33.96, -25.61)));
        assert_eq!(pair("−33.96 −25.61"), Some((-33.96, -25.61)));
    }

    #[test]
    fn reads_hemisphere_letters() {
        assert_eq!(pair("33.96 S 25.61 E"), Some((-33.96, 25.61)));
        assert_eq!(pair("33.96S, 25.61W"), Some((-33.96, -25.61)));
        assert_eq!(pair("S 33.96 W 25.61"), Some((-33.96, -25.61)));
        assert_eq!(pair("n52.3 e0.28"), Some((52.3, 0.28)));
    }

    #[test]
    fn letters_override_the_order() {
        assert_eq!(pair("25.61 E 33.96 S"), Some((-33.96, 25.61)));
    }

    #[test]
    fn reads_degrees_minutes_and_seconds() {
        assert_eq!(
            pair("52°18'14.1\"N 0°17'03.6\"E"),
            Some((52.303917, 0.284333))
        );
        assert_eq!(pair("33° 57′ 36″ S, 25° 36′ 36″ E"), Some((-33.96, 25.61)));
        assert_eq!(pair("52°18.6'N 0°17.4'W"), Some((52.31, -0.29)));
        assert_eq!(pair("-33°57'36'' 25°36'36''"), Some((-33.96, 25.61)));
    }

    #[test]
    fn reads_a_google_maps_url() {
        assert_eq!(
            pair("https://www.google.com/maps/place/Wicken+Fen/@52.3105,0.2924,15z/data=!3m1"),
            Some((52.3105, 0.2924))
        );
    }

    #[test]
    fn rejects_out_of_range_values() {
        assert_eq!(pair("91, 0"), None);
        assert_eq!(pair("0, 180.5"), None);
        assert_eq!(pair("-90.1 0"), None);
        assert_eq!(pair("52°60'N 0°17'E"), None);
        assert_eq!(pair("52°18'60\"N 0°17'E"), None);
        assert_eq!(pair("90, -180"), Some((90.0, -180.0)));
    }

    #[test]
    fn rejects_what_is_not_a_pair() {
        for query in [
            "",
            "52.3",
            "52.3 0.28 15",
            "Norwich",
            "Wicken Fen",
            "St Ives",
            "52.3 N 0.28 N",
            "-52.3 N 0.28 E",
            "N 52.3 0.28 E",
            "52.5°18'N 0°17'E",
            "52'18°N 0°E",
            "1.2.3 4",
        ] {
            assert_eq!(pair(query), None, "{query}");
        }
    }
}
