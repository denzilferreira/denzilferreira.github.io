---
title: "Transcriber: meeting transcription and notes for Linux"
date: 2026-12-05
summary: "Notes on Transcriber, a Linux meeting transcription app using PipeWire audio capture and OpenAI-compatible APIs."
cover:
  image: images/transcriber.jpg
  relative: true
  hiddenInSingle: true
---

[Repository: denzilferreira/Transcriber](https://github.com/denzilferreira/Transcriber)

Transcriber records your microphone and computer audio at the same time, transcribes the meeting with an OpenAI-compatible API, and keeps a live draft of the notes visible while the meeting runs.

![Transcriber meeting notes](images/transcriber.jpg)

## How it works

- **Audio capture:** PipeWire provides the default microphone input and the monitor of the default output sink. Both are resolved again whenever recording starts, so headset changes do not require reconfiguring the app.
- **Transcription:** a voice-activity chunker splits audio at silences, and each chunk is transcribed in parallel. Duplicate sentences picked up by both the microphone and speaker monitor are deduplicated.
- **Notes:** the summarizer merges new transcript lines into a live draft roughly every 20 seconds. When recording stops, it generates a final write-up with a title, summary, key points, decisions, action items and open questions.
- **After the meeting:** notes and the raw transcript are stored as Markdown in `~/.local/share/transcriber/sessions/`. They remain editable, can be revised with model instructions, and can be exported as a paginated A4 PDF.

## Requirements and install

Transcriber needs Linux with PipeWire and an OpenAI-compatible endpoint for transcription (`/v1/audio/transcriptions`) and summarization (`/v1/chat/completions`). It can run from source with `cargo run --release`, or be packaged as an RPM or Flatpak; see the repository README for the exact commands and preferences.

Audio chunks are sent to the API you configure. For fully local processing, point both endpoints at local transcription and chat-model servers.
