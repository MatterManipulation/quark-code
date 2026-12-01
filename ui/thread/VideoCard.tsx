// A video file held beside a thread, as Code plays it: Matter serves the file
// with byte ranges (`fileUrl`), so the player seeks, from whichever computer
// the thread runs on. Whether the file is still there is asked of the same
// address, for its first byte, as the card draws, and again when the player
// fails without saying whether the file or the connection did. A file that is
// gone, a computer that doesn't answer and a file that can't be played each
// say so in words, with no player; only the unanswered one has Try again,
// which picks the file up where it stopped. Nothing here downloads or records.
import { Button, ListState } from "@matter/ui";
import { useContext, useEffect, useRef, useState } from "react";
import { videoName } from "../../src/stored/holds.ts";
import { ClientContext } from "../client.ts";
import "../review/review.css";

/** Whether the file answers. Matter's files answer 404 for one missing; a
 * server's failure or no answer at all is the computer out of reach. */
type Standing = "asking" | "there" | "gone" | "away" | "unplayable";

const standingOf = (status: number): Standing =>
  status === 404 ? "gone" : status >= 500 ? "away" : status >= 400 ? "unplayable" : "there";

// The media element's own codes (`MediaError`): these two settle it; any
// other is asked of the file's address again.
const MEDIA_ERR_NETWORK = 2;
const MEDIA_ERR_DECODE = 3;

export function VideoCard({ path }: { path: string }) {
  const client = useContext(ClientContext);
  const url = client?.fileUrl(path);
  const [standing, setStanding] = useState<Standing>("asking");
  // Each ask of the address; one after the player failed reads a file that
  // answers as one it can't play.
  const [ask, setAsk] = useState({ tries: 0, afterPlayer: false });
  const resumeAt = useRef(0);
  const askAgain = (afterPlayer: boolean) => {
    setStanding("asking");
    setAsk((last) => ({ tries: last.tries + 1, afterPlayer }));
  };
  useEffect(() => {
    if (url === undefined) return;
    const asking = new AbortController();
    fetch(url, { headers: { Range: "bytes=0-0" }, signal: asking.signal }).then(
      (answer) => {
        void answer.body?.cancel();
        const standing = standingOf(answer.status);
        setStanding(ask.afterPlayer && standing === "there" ? "unplayable" : standing);
      },
      () => {
        if (!asking.signal.aborted) setStanding("away");
      },
    );
    return () => asking.abort();
  }, [url, ask]);
  const name = videoName(path);
  if (standing === "gone") return <ListState>{name} isn't there any more.</ListState>;
  if (standing === "unplayable") return <ListState>{name} can't be played.</ListState>;
  if (standing === "away")
    return (
      <div className="code-review-state">
        <ListState>The computer with {name} isn't reachable.</ListState>
        <Button size="sm" onClick={() => askAgain(false)}>
          Try again
        </Button>
      </div>
    );
  return (
    <figure className="code-video">
      {standing === "there" && (
        // biome-ignore lint/a11y/useMediaCaption: a recording of a window has no speech to caption
        <video
          className="code-video-player"
          src={url}
          controls
          preload="metadata"
          onLoadedMetadata={(event) => {
            event.currentTarget.currentTime = resumeAt.current;
          }}
          onError={(event) => {
            const player = event.currentTarget;
            resumeAt.current = player.currentTime;
            const code = player.error?.code;
            if (code === MEDIA_ERR_NETWORK) setStanding("away");
            else if (code === MEDIA_ERR_DECODE) setStanding("unplayable");
            else askAgain(true);
          }}
        />
      )}
      <figcaption className="code-video-name">{name}</figcaption>
    </figure>
  );
}
