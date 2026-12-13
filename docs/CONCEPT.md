# Concept

Streamist is a personal music streaming service that its owner hosts on Cloudflare. Three
commitments decide what belongs in it.

## Self-hosted, never a SaaS

Each instance belongs to one owner, who may invite a few more accounts. Streamist is not offered
to the public as a service, so it has no plans, quotas, billing, or sign-up. The only limits are
the owner's Cloudflare account and the technical ceilings of the media pipeline, which exist to
protect the instance rather than to meter it.

An instance is deployed from a fork of this repository by its GitHub Actions; every setting comes
from the `production` environment, so a fork deploys without source changes. The maintainer's own
instance is deployed the same way and serves as the working example.

## One build of every client

The CLI and the native apps connect to any instance: the user enters the server origin when
signing in, and nothing in a release is bound to a hostname, signing identity, or resource name
of a particular instance. This repository builds and distributes them once, through npm and
GitHub Releases, so neither instance owners nor users build a client themselves. Server and
clients share one version.

## A data store that agents manage

Everything a user can do to a library is also available to AI agents: through the CLI, through
the MCP endpoint at `/mcp`, and through WebMCP in the web app (not implemented yet). These
surfaces use the same commands, validation, and authorization as the UI, so an agent can neither
do less nor bypass more than a person.

Streamist itself contains no AI features, such as tagging, recommendation, or summarization, and
calls no model. It stays a well-structured, well-validated store whose data agents read and
edit; the intelligence lives in the agent the user chooses.
