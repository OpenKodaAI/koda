# 0217. Dictation runs on this computer

## Context

The microphone of the chat needed a transcription model of a provider with an API key. A
person who works with the plan of a CLI has none, and never will: no CLI transcribes. For
them the button was a link to the page of the providers, which said nothing about speech.

Options:

1. **The speech recognition of the system.** macOS has one, Windows another. Both need a
   native module for each system, macOS asks for a second permission, and the recognition of
   some languages runs on a server of the vendor.
2. **The Web Speech API of Chromium.** It sends the recording to Google and has no key in
   Electron.
3. **`whisper.cpp` or another program.** One more binary for each system, to build, sign and
   update.
4. **A model in the library that Koda already has.** `@huggingface/transformers` with
   `onnxruntime-node` runs the search model of the memory. It runs Whisper too.

## Decision

Option 4, with Whisper small. L14 §5.5.1 has the files and the rules.

**Small, not base.** Base needs a third of the download and gets one word in seven wrong in
Portuguese, so a person corrects every sentence. Small gets one in thirteen wrong.

**Nothing is downloaded before a yes.** The yes is given at the computer, where the size
stands on the button. A phone uses the model of the computer that it is paired with.

**In parts.** A quarter of a gigabyte in one request starts from zero whenever a line breaks.

**The page decodes.** The Core would need ffmpeg for what a browser records. The browser that
recorded it can decode it.

**This computer comes before a provider, unless a person chose one.** Who downloaded the
model did it to dictate here. Nobody is moved to a paid model when the chosen one is gone.

## Consequences

- No new dependency, no new program, one more worker.
- 252 MB on the disk, and about a gigabyte of memory while it listens and for five minutes
  after.
- It is slower than a provider. Two threads of a busy machine took about as long as the
  recording itself.
- Names and rare words come out wrong more often than with a large model. A person who wants
  better words chooses a provider in the settings.
- A Mac with an Intel processor has no local way, because the runtime has no build for it.
- Attached recordings and voice notes still need a provider.
