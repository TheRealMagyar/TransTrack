// The Rust library in core/. See core/src/lib.rs.
#include <stddef.h>
#include <stdint.h>

typedef struct { uint16_t status; char *kind; uint8_t *body; size_t len; } TTReply;

/// Answers "/path?query". Waits for the network: never call it on the main thread. Give the reply back to tt_free.
TTReply tt_request(const char *url);
void tt_free(TTReply reply);
/// The app has gone to the background.
void tt_pause(void);
