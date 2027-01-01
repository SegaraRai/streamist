---
summary: What Streamist is, what can and cannot be undone, what only the user can do and where, how playback works across devices, what profiles are for, how to get the apps, and how to update an instance. Read it to answer questions about Streamist itself.
---

# About Streamist

Streamist is a personal music streaming service that its owner runs on their own Cloudflare account.
There is no official hosting, plan or subscription: each instance has its own address, such as
`streamist.example.com`, and its owner pays Cloudflare for what it uses.

- The owner can invite others. Each account is separate and private: its library, playlists and
  playback history are not shown to anyone else on the instance. The owner sees who the members are
  and when they were last active, but not their music. As the owner also runs the storage behind
  Streamist, members should be people who trust them.
- Streamist has no AI features. Agents work on a library from outside, with the permissions that the
  user gives them.
- This guide comes with the instance and describes the version it runs.

## What happens to files and edits

- **Uploaded files are kept unchanged.** Streamist plays smaller Opus versions made from them, and
  the originals can be downloaded at any time. Editing a title or a credit does not change the file.
- **Deleted items stay in the trash for 30 days.** This covers tracks, albums, artists, playlists,
  tags, images and attachments, which can be restored until then.
- **Edits, merges, and splits cannot be undone.** Deleting a profile or removing a track from a
  playlist is also permanent. The instance backs up its data every day, but restoring a backup brings
  back the whole library as it was then, so it is a last resort.

## What only the user can do

No agent, native app, or CLI can perform the following actions, regardless of permissions. The user
does them on the instance's website, in a browser:

| Task                                             | Where                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Add, rename or delete a passkey                  | [Settings → Passkeys](https://streamist.example.com/settings#passkeys)             |
| Change what an agent, an app or the CLI may do   | [Settings → Connected apps](https://streamist.example.com/settings#connected-apps) |
| Edit the library policy                          | [Settings → Library policy](https://streamist.example.com/settings#policy)         |
| Delete items in the trash before the 30 days end | [Trash](https://streamist.example.com/trash)                                       |
| Erase playback history                           | [Settings → Library → Playback history](https://streamist.example.com/history)     |

An agent only sees the tools that its permissions allow. If one is missing, such as uploading,
controlling playback or reading the playback history, the user may be able to allow it under
[Settings → Connected apps](https://streamist.example.com/settings#connected-apps). Some agents
display newly granted tools only after reconnecting. Members, invitations and backups are available
only to the owner of the instance.

## Playing across devices

Devices signed in to the same account and using the same profile share one queue and playback
position. Only one device plays at a time; other devices display its playback state and can control
it.

- **Transferring playback:** select a device from the player's device list. The queue and playback
  position transfer with it. Devices appear in the list while Streamist is open on them.
- **Starting playback:** starting a track on one device plays on whichever device is already playing
  or was paused less than 15 minutes ago. To listen on the current device instead, transfer playback
  to it.
- **Playing different music at the same time:** use a different profile on each device, as described
  below. Streamist does not support synchronized multi-device playback.

## Profiles

A profile is another view of the same library within one account. Create and edit profiles on the
[Profiles page](https://streamist.example.com/profiles), and switch between them from the bottom of
the sidebar. The choice applies to that browser or app, not to the whole account.

- **Showing part of the library:** a profile shows either the whole library or selected music only,
  with exceptions for albums, tracks, playlists, and tags. A rule for a track overrides one for its
  album, which overrides one for a tag. Playlists omit tracks hidden from the profile.
- **Playing independently:** each profile has its own queue, devices, and playback history. To play
  different music in the living room and at a desk under one account, create a profile showing the
  full library and switch one device to it. The two profiles cannot see or control each other's
  playback.
- **Read-only:** managed profiles (any profile other than the owner profile) cannot modify the
  library, including playlists. Switch back to the owner profile to edit or import.
- **A view, not a lock:** anyone signed in to the account can switch to another profile. For someone
  who should have their own library and playlists, the owner of the instance can send an invitation
  instead.

## Getting the apps

Every app works with any instance: enter the instance's address when signing in.

| Where        | How                                                                                                  |
| ------------ | ---------------------------------------------------------------------------------------------------- |
| Web          | Open [the instance's address](https://streamist.example.com/). The browser can install it as an app. |
| Windows      | Installer or portable archive from [GitHub Releases][releases]                                       |
| Android      | APK from [GitHub Releases][releases], for 64-bit devices with Android 14 or later                    |
| Command line | `npm install -g @streamist/cli`, or an archive from [GitHub Releases][releases]                      |

In a browser on Windows or Android, [Settings → This device](https://streamist.example.com/settings#get-app)
provides a download link for the app version matching this instance. There is no app for iPhone,
iPad, macOS or Linux; use the web there.

For offline listening, select **Save offline** from the menu of a track, album, or playlist on that
device. Saved tracks play from that copy even when online, regardless of the playback quality setting.

## Choosing how to do something

- **Importing a few files:** use the [Import page](https://streamist.example.com/upload), or an agent
  with upload permissions that can send files over HTTP.
- **Importing many files, or files longer than four hours:** use the CLI or the Windows app. Both
  can transcode files locally instead of on the server, which rejects files longer than four hours.
- **Downloading many files:** the command line.
- **Moving from another player or service with its playlists and dates:** the [migration
  guide][import]. It needs a script and access to the instance's settings, so it is a task for an agent
  that can run commands.

## Running an instance

- **Updating:** the owner syncs their fork on GitHub, which deploys the latest release. The Windows
  and Android apps offer their own updates, and the command line updates through npm.
- **Setting up, updating and settings:** the [deployment guide][deploy]
- **Restoring a backup:** the [restore guide][restore]. Look in the trash first.
- **All commands:** the [command line guide][cli]
- **What changed:** the [release notes][releases]

These links point to the latest release, which may be newer than this instance.

[cli]: https://github.com/SegaraRai/streamist/blob/HEAD/packages/cli/README.md
[deploy]: https://github.com/SegaraRai/streamist/blob/HEAD/deploy/README.md
[import]: https://github.com/SegaraRai/streamist/blob/HEAD/docs/IMPORT.md
[releases]: https://github.com/SegaraRai/streamist/releases
[restore]: https://github.com/SegaraRai/streamist/blob/HEAD/deploy/RESTORE.md
