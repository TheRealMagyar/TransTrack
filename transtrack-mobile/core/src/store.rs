//! What the app keeps on the phone, so that it still has something to show without the internet: the latest answers
//! and the map tiles seen before. Every item is a file of its own; the oldest go when a folder grows too big.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Folder and size limit in bytes.
#[derive(Clone, Copy)]
pub struct Shelf { name: &'static str, limit: u64 }
/// The latest vehicles and notices.
pub const LIVE: Shelf = Shelf { name: "live", limit: 20 << 20 };
pub const ANSWERS: Shelf = Shelf { name: "answers", limit: 20 << 20 };
pub const SEARCHES: Shelf = Shelf { name: "searches", limit: 2 << 20 };
pub const TILES: Shelf = Shelf { name: "tiles", limit: 120 << 20 };

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static WRITTEN: AtomicU32 = AtomicU32::new(0);

/// Tells where to keep things. Until then nothing is kept.
pub fn open(dir: &str) {
    if dir.is_empty() || ROOT.set(PathBuf::from(dir)).is_err() {
        return;
    }
    std::thread::spawn(|| [LIVE, ANSWERS, SEARCHES, TILES].map(trim));
}

/// A file name that stays the same for a key from one start to the next (FNV-1a).
fn name(key: &str) -> String {
    format!("{:016x}", key.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x100_0000_01b3)))
}

fn path(shelf: Shelf, key: &str) -> Option<PathBuf> {
    Some(ROOT.get()?.join(shelf.name).join(name(key)))
}

pub fn put(shelf: Shelf, key: &str, bytes: &[u8]) {
    let Some(to) = path(shelf, key) else { return };
    let n = WRITTEN.fetch_add(1, Relaxed);
    if let Err(e) = write(&to, bytes, n) {
        eprintln!("Mentés: {e}");
    }
    if n % 500 == 499 {
        std::thread::spawn(move || trim(shelf));
    }
}

/// Written beside its place and then moved there, so a half-written file is never read back.
fn write(to: &Path, bytes: &[u8], n: u32) -> std::io::Result<()> {
    if let Some(dir) = to.parent() {
        fs::create_dir_all(dir)?;
    }
    let beside = to.with_extension(format!("{n}"));
    fs::write(&beside, bytes).and_then(|()| fs::rename(&beside, to)).inspect_err(|_| { let _ = fs::remove_file(&beside); })
}

/// The bytes, and when they were written.
pub fn get(shelf: Shelf, key: &str) -> Option<(i64, Vec<u8>)> {
    read(&path(shelf, key)?)
}

fn read(from: &Path) -> Option<(i64, Vec<u8>)> {
    let at = fs::metadata(from).ok()?.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs();
    Some((at as i64, fs::read(from).ok()?))
}

/// Marks something as still in use, so that it is among the last to go.
pub fn used(shelf: Shelf, key: &str, at: i64) {
    if crate::model::now() - at > 86_400 {
        if let Some(f) = path(shelf, key).and_then(|p| fs::File::options().append(true).open(p).ok()) {
            let _ = f.set_modified(SystemTime::now());
        }
    }
}

/// Everything on a shelf, newest first.
pub fn all(shelf: Shelf) -> Vec<Vec<u8>> {
    let Some(dir) = ROOT.get() else { return Vec::new() };
    let mut found = files(&dir.join(shelf.name));
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().filter_map(|f| fs::read(f.2).ok()).collect()
}

fn files(dir: &Path) -> Vec<(SystemTime, u64, PathBuf)> {
    let entries = fs::read_dir(dir).into_iter().flatten().flatten();
    entries.filter_map(|e| { let m = e.metadata().ok()?; Some((m.modified().ok()?, m.len(), e.path())) }).collect()
}

fn trim(shelf: Shelf) {
    let Some(root) = ROOT.get() else { return };
    let mut found = files(&root.join(shelf.name));
    // Left behind when the app was ended in the middle of a write.
    found.retain(|(at, _, p)| {
        let stray = p.extension().is_some() && at.elapsed().is_ok_and(|t| t > Duration::from_secs(60));
        if stray {
            let _ = fs::remove_file(p);
        }
        !stray
    });
    let mut size: u64 = found.iter().map(|f| f.1).sum();
    if size <= shelf.limit {
        return;
    }
    found.sort_by_key(|f| f.0);
    for (_, len, p) in found {
        if size <= shelf.limit / 10 * 8 {
            break;
        }
        if fs::remove_file(p).is_ok() {
            size -= len;
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// One folder for all tests of a run, because the place is set only once.
    pub fn folder() {
        open(&std::env::temp_dir().join(format!("transtrack-{}", std::process::id())).to_string_lossy());
    }

    #[test]
    fn keeps_and_gives_back() {
        folder();
        assert_eq!(get(ANSWERS, "nincs ilyen"), None);
        put(ANSWERS, "a", b"1");
        put(ANSWERS, "a", b"2");
        let (at, bytes) = get(ANSWERS, "a").unwrap();
        assert!(bytes == b"2" && (crate::model::now() - at).abs() < 5);
        assert_eq!(get(TILES, "a"), None);
    }

    #[test]
    fn the_oldest_goes_first() {
        folder();
        let small = Shelf { name: "small", limit: 100 };
        for (i, key) in ["old", "mid", "new"].iter().enumerate() {
            put(small, key, &[0; 40]);
            let f = fs::File::options().append(true).open(path(small, key).unwrap()).unwrap();
            f.set_modified(SystemTime::now() - Duration::from_secs(1000 - 100 * i as u64)).unwrap();
        }
        trim(small);
        assert!(get(small, "old").is_none() && get(small, "mid").is_some() && get(small, "new").is_some());
    }
}
