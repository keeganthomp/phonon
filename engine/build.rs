use std::{env, fs, path::PathBuf};

fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let pitches: Vec<_> = (0..128)
        .map(|i| 440. * 2f32.powf((i as f32 - 69.) / 12.))
        .collect();
    fs::write(out.join("pitches.rs"), format!("{pitches:?}")).unwrap();
    let table: Vec<_> = (0..=4096)
        .map(|i| (std::f64::consts::TAU * i as f64 / 4096.).sin() as f32)
        .collect();
    fs::write(out.join("sine.rs"), format!("{table:?}")).unwrap();
    println!("cargo:rerun-if-changed=build.rs");
}
