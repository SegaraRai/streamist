# Concept

Streamist is a self-hosted personal music streaming service built on Cloudflare. Three core
principles define its scope.

## Self-hosted, never a SaaS

Each instance has a single owner who can invite additional accounts. Streamist is not a public
multi-tenant service, so it has no plans, quotas, billing, or open sign-up. The only limits are
the owner's Cloudflare account limits and fixed technical limits in the media pipeline, which
protect the instance rather than meter usage.

Instances deploy from a fork of this repository using GitHub Actions. All configuration comes
from the `production` environment, so forks deploy without modifying source files. The
maintainer's instance deploys the same way and serves as the reference deployment.

## One build of every client

The CLI and native apps work with any instance: users enter the server origin when signing in,
and release builds contain no hardcoded hostname, signing identity, or instance-specific resource
names. This repository builds and distributes all clients once via npm and GitHub Releases, so
neither instance owners nor users need to build clients from source. The server and clients share
a single version number.

## A data store that agents manage

Every library operation available to a user is also exposed to AI agents via the CLI, the `/mcp`
endpoint, and WebMCP in the web app. These interfaces share the same commands, validation, and
authorization as the UI, so agents have the exact same capabilities and restrictions as users.

Streamist itself includes no built-in AI features (such as tagging, recommendations, or
summarization) and makes no model calls. It remains a structured, validated data store that
external agents read and modify.
