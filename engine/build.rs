use std::{env, fs, path::Path};

fn main() {
    let table: Vec<_> = (0..=4096)
        .map(|i| (std::f64::consts::TAU * i as f64 / 4096.).sin() as f32)
        .collect();
    fs::write(
        Path::new(&env::var("OUT_DIR").unwrap()).join("sine.rs"),
        format!("{table:?}"),
    )
    .unwrap();
    println!("cargo:rerun-if-changed=build.rs");
}
