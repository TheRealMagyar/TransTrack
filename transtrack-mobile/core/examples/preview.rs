//! Serves the app's page to a desktop browser, for development only: `cargo run --example preview`, then open http://localhost:3030
use std::io::{BufRead, BufReader, Write};

fn main() {
    let listener = std::net::TcpListener::bind("127.0.0.1:3030").expect("3030-as port");
    println!("http://localhost:3030");
    for stream in listener.incoming().flatten() {
        std::thread::spawn(move || {
            let mut line = String::new();
            let mut reader = BufReader::new(&stream);
            let _ = reader.read_line(&mut line);
            while { let mut h = String::new(); reader.read_line(&mut h).is_ok_and(|n| n > 2) } {}
            let r = transtrack::request(line.split(' ').nth(1).unwrap_or("/"));
            let _ = write!(&stream, "HTTP/1.1 {} X\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", r.status, r.kind, r.body.len());
            let _ = (&stream).write_all(&r.body);
        });
    }
}
