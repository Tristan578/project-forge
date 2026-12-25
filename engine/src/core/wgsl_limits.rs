//! What the code of a creator's shader may ask of the parser.
//!
//! `naga` reads nested code with nested calls, and the engine has a small stack in the browser:
//! 1 KB of `!` ended the engine, and with it the work in the editor. A published or remixed game
//! brings the code of a stranger, and it is read on every opening of the scene. So this counts
//! first, in one pass and without a call for each level. The limits are far below what the
//! browser takes (`e2e/engine/shaderEffects.spec.ts` reads code that is just within them).

/// Brackets inside brackets, of every kind.
const MAX_NESTING: usize = 32;
/// Templates inside templates, such as `array<vec4<f32>, 4>`.
const MAX_TEMPLATES: usize = 16;
/// Signs such as `!`, `+` and `.` in one statement. Each one nests the next.
const MAX_OPERATORS: usize = 200;
/// Each `else if` is inside the one before it.
const MAX_ELSE: usize = 32;
/// The sizes of all arrays, multiplied, because an array can be made of the ones before it.
/// `naga` computes the size of a type in bytes and panics when it does not fit in 32 bits.
const MAX_ARRAY_PRODUCT: u64 = 1 << 20;
/// Each one is looked at to its end.
const MAX_ARRAYS: usize = 64;

/// Why `code` is more than the parser may be given, or `None`.
pub fn too_much(code: &str) -> Option<String> {
    let code = without_comments(code);
    let tokens = tokens(&code);
    let (mut nesting, mut templates, mut operators, mut elses) = (0_usize, 0_usize, 0_usize, 0_usize);
    let (mut elements, mut arrays) = (1_u64, 0_usize);
    for (i, token) in tokens.iter().enumerate() {
        match *token {
            "(" | "[" | "{" => {
                nesting += 1;
                if nesting > MAX_NESTING {
                    return Some(format!("Brackets are nested more than {MAX_NESTING} deep"));
                }
            }
            ")" | "]" | "}" => nesting = nesting.saturating_sub(1),
            _ => {}
        }
        match *token {
            ";" | "{" | "}" => (operators, templates) = (0, 0),
            "(" | ")" | "]" | "," => {}
            "else" => {
                elses += 1;
                if elses > MAX_ELSE {
                    return Some(format!("There are more than {MAX_ELSE} else branches. Use a switch"));
                }
            }
            "binding_array" => return Some("Custom code must not use binding_array".to_string()),
            "array" => {
                arrays += 1;
                if arrays > MAX_ARRAYS {
                    return Some("The arrays are too many or too long".to_string());
                }
                let Some(length) = array_length(&tokens[i + 1..]) else {
                    return Some("Write the length of an array as a number".to_string());
                };
                elements = elements.saturating_mul(length.max(1));
                if elements > MAX_ARRAY_PRODUCT {
                    return Some("The arrays are too many or too long".to_string());
                }
            }
            sign if !sign.starts_with(is_word) => {
                operators += 1;
                if operators > MAX_OPERATORS {
                    return Some(format!("One statement has more than {MAX_OPERATORS} operators. Split it"));
                }
                match sign {
                    "<" => templates += 1,
                    ">" => templates = templates.saturating_sub(1),
                    _ => {}
                }
                if templates > MAX_TEMPLATES {
                    return Some(format!("Types are nested more than {MAX_TEMPLATES} deep"));
                }
            }
            _ => {}
        }
    }
    None
}

fn is_word(c: char) -> bool {
    c == '_' || c.is_alphanumeric()
}

/// Words, numbers, and each sign by itself, except `<<`, `<=` and the point in a number, which
/// nest nothing.
fn tokens(code: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut rest = code.trim_start();
    while let Some(first) = rest.chars().next() {
        let mut end = first.len_utf8();
        if is_word(first) {
            end = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
            // 0.5, but not v.x
            if first.is_ascii_digit() && rest[end..].starts_with('.') && rest[end + 1..].starts_with(|c: char| c.is_ascii_digit()) {
                end += 1 + rest[end + 1..].find(|c| !is_word(c)).unwrap_or(rest.len() - end - 1);
            }
        } else if rest.starts_with("<<") || rest.starts_with("<=") {
            end = 2;
        }
        tokens.push(&rest[..end]);
        rest = rest[end..].trim_start();
    }
    tokens
}

/// How many elements the array has whose name is right before `after`. `None` when the code
/// computes the length.
fn array_length(after: &[&str]) -> Option<u64> {
    let mut after = after;
    if after.first() == Some(&"<") {
        let (inside, rest) = until_closed(after, "<", ">");
        if let Some(comma) = last_comma(inside) {
            let [length] = &inside[comma + 1..] else { return None };
            return length.trim_end_matches(['u', 'i']).parse().ok();
        }
        after = rest;
    }
    if after.first() != Some(&"(") {
        return Some(1);
    }
    let (inside, _) = until_closed(after, "(", ")");
    Some(top_level_commas(inside).count() as u64 + 1)
}

/// The tokens between the bracket that `tokens` begins with and the one that closes it, and
/// those after it. The signs in brackets of another kind do not count.
fn until_closed<'a, 'b>(tokens: &'a [&'b str], open: &str, close: &str) -> (&'a [&'b str], &'a [&'b str]) {
    let (mut depth, mut others) = (0_usize, 0_usize);
    for (i, token) in tokens.iter().enumerate() {
        if others == 0 && *token == open {
            depth += 1;
        } else if others == 0 && *token == close {
            depth -= 1;
            if depth == 0 {
                return (&tokens[1..i], &tokens[i + 1..]);
            }
        } else if matches!(*token, "(" | "[" | "{") {
            others += 1;
        } else if matches!(*token, ")" | "]" | "}") {
            others = others.saturating_sub(1);
        }
    }
    (&tokens[1..], &[])
}

fn top_level_commas<'a>(tokens: &'a [&str]) -> impl Iterator<Item = usize> + 'a {
    let mut depth = 0_usize;
    tokens.iter().enumerate().filter_map(move |(i, token)| {
        match *token {
            "(" | "[" | "{" => depth += 1,
            ")" | "]" | "}" => depth = depth.saturating_sub(1),
            _ => {}
        }
        (depth == 0 && *token == ",").then_some(i)
    })
}

/// The comma before the length: not one inside `array<f32, 2>`, which closes before it.
fn last_comma(tokens: &[&str]) -> Option<usize> {
    let (mut templates, mut from, mut last) = (0_i64, 0, None);
    for i in top_level_commas(tokens) {
        for token in &tokens[from..i] {
            templates += i64::from(*token == "<") - i64::from(*token == ">");
        }
        from = i;
        if templates == 0 {
            last = Some(i);
        }
    }
    last
}

/// Comments as `naga` sees them: they nest, and a line ends at more than `\n`.
fn without_comments(code: &str) -> String {
    let mut out = String::with_capacity(code.len());
    let mut chars = code.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '/' {
            out.push(c);
            continue;
        }
        match chars.peek() {
            Some('/') => {
                for c in chars.by_ref() {
                    if matches!(c, '\u{a}'..='\u{d}' | '\u{85}' | '\u{2028}' | '\u{2029}') {
                        break;
                    }
                }
                out.push('\n');
            }
            Some('*') => {
                chars.next();
                let mut depth = 1;
                let mut previous = chars.next();
                for c in chars.by_ref() {
                    match (previous, c) {
                        (Some('*'), '/') => {
                            previous = None;
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        (Some('/'), '*') => {
                            previous = None;
                            depth += 1;
                        }
                        _ => previous = Some(c),
                    }
                }
                out.push(' ');
            }
            _ => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::too_much;
    use crate::core::custom_wgsl::{validate_slot_effect, validate_user_effect};

    /// The code that ended the engine in the browser, and the same just within the limits.
    #[test]
    fn code_that_nests_too_much_is_refused_before_it_is_parsed() {
        let bang = |n: usize| format!("let a = {}true; return base_color;", "!".repeat(n));
        let sine = |n: usize| format!("let a = {}time{}; return base_color;", "sin(".repeat(n), ")".repeat(n));
        let plus = |n: usize| format!("let a = time{}; return base_color;", "+time".repeat(n));
        let elses = |n: usize| format!("if time < 0.0 {{}}{} return base_color;", " else if time < 1.0 {}".repeat(n));
        let blocks = |n: usize| format!("{}{} return base_color;", "{".repeat(n), "}".repeat(n));
        let doubled = |n: usize| {
            let lets: String = (0..n).map(|i| format!("let a{} = array(a{i}, a{i});", i + 1)).collect();
            format!("let a0 = time; {lets} return base_color;")
        };
        for (name, code, most, attack) in [
            ("unary", &bang as &dyn Fn(usize) -> String, 199, 1003),
            ("calls", &sine, 32, 222),
            ("operators", &plus, 199, 1004),
            ("else if", &elses, 32, 500),
            ("blocks", &blocks, 32, 500),
            ("arrays of arrays", &doubled, 20, 29),
        ] {
            let checked = validate_user_effect(&code(most));
            assert!(checked.valid, "{name}: {:?}", checked.error);
            for n in [most + 2, attack, 5_000] {
                assert!(too_much(&code(n)).is_some(), "{name} {n}");
                assert!(!validate_user_effect(&code(n)).valid && !validate_slot_effect(&code(n)).valid, "{name} {n}");
            }
        }
        let types = |n: usize| format!("var a: {}f32{}; return base_color;", "array<".repeat(n), ", 1>".repeat(n));
        assert!(validate_user_effect(&types(16)).valid);
        assert!(too_much(&types(17)).is_some());
    }

    #[test]
    fn an_array_is_no_larger_than_a_picture_needs() {
        for fine in [
            "array<vec3<f32>, 4>(a, b, c, d)", "array<f32, 9u>", "array<array<f32, 16>, 16>", "array(1.0, 2.0)",
            "array<vec2<f32>>(vec2<f32>(0.0, 1.0), vec2<f32>(1.0, 0.0))", "array<f32, 1048576>",
        ] {
            assert_eq!(too_much(fine), None, "{fine}");
        }
        for large in [
            "array<f32, 1048577>", "array<array<f32, 65536>, 65536>", "array<f32, 1 << 30>", "array<f32, N>",
            "array<f32, 0x7fffffff>", "array /* */ <array<f32, 2048>, /* , 1 */ 2048>", "binding_array<f32, 2>",
            "array<array(1,2), select(1, 2, 3 > 2), 4294967296>",
        ] {
            assert!(too_much(large).is_some(), "{large}");
        }
    }

    #[test]
    fn a_comment_neither_counts_nor_hides_anything() {
        assert_eq!(too_much(&format!("// {}\n/* {} /* }} */ {} */ return base_color;", "!".repeat(900), "(".repeat(900), "(".repeat(900))), None);
        let bangs = "!".repeat(900);
        for hidden in [format!("// \r{bangs}"), format!("// \u{2028}{bangs}"), format!("/* */{bangs}"), format!("/*/ */{bangs}"), format!("1 / {bangs}")] {
            assert!(too_much(&hidden).is_some());
        }
    }

    #[test]
    fn an_ordinary_shader_is_far_from_the_limits() {
        let plasma = "
            let p = uv * 8.0 - vec2<f32>(4.0, 4.0);
            var v = sin(p.x + time) + sin((p.y + time) * 0.5) + sin((p.x + p.y + time) * 0.5);
            let c = p + 0.5 * vec2<f32>(sin(time * 0.33), cos(time * 0.5));
            v += sin(sqrt(dot(c, c) + 1.0) + time);
            let palette = array<vec3<f32>, 4>(vec3<f32>(0.5, 0.0, 0.2), vec3<f32>(1.0, 0.6, 0.1), vec3<f32>(0.1, 0.9, 0.5), vec3<f32>(0.0, 0.2, 0.8));
            var sum = vec3<f32>(0.0);
            for (var i = 0; i < 4; i++) {
                if i % 2 == 0 { sum += palette[i] * (0.5 + 0.5 * sin(v * 3.14159 + f32(i))); } else { sum += palette[i] * 0.25; }
            }
            return vec4<f32>(mix(base_color.rgb, sum, 0.8), base_color.a);";
        let checked = validate_user_effect(plasma);
        assert!(checked.valid, "{:?}", checked.error);
    }
}
