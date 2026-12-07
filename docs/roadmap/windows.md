# Windows

Milestone not started. Part of the [improvements](../improvements.md#windows).

Graze ships on Windows alongside macOS. Testing uses a Windows VM; there is no CI on every push. [Windows bring-up](windows-bring-up.md) adds its findings here as steps.

- [ ] [Fix the bring-up findings](#fix-the-bring-up-findings)
- [ ] [Verify Graze in the VM](#verify-graze-in-the-vm)
- [ ] [Build releases on demand](#build-releases-on-demand)

## Fix the bring-up findings

To be broken into steps from the bring-up's list.

## Verify Graze in the VM

Run the verification of each completed milestone in the Windows VM, including native playback through WASAPI and Drag-out into Explorer and a DAW.

**Verification.** Every check passes in the VM, or the exceptions are listed here with reasons.

## Build releases on demand

A GitHub Actions workflow, started manually, builds the macOS and Windows installers and attaches them to a draft release. Code signing for each platform is decided here.

**Verification.** One run produces a macOS bundle and a Windows installer, and both install and launch on a clean machine or VM.
