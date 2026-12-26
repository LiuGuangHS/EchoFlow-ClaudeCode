---
title: What EchoFlow AgentMates is
nav_title: What it is
description: An AI coding workbench that runs on your own machine. You pick the model; you approve every change.
order: 0
---

# What EchoFlow AgentMates is

It's an app on your computer. You hand it a project folder, describe what you want in plain language, and it goes off to read the code, edit files, and run commands — with every change laid out in front of you, waiting for your approval.

![An example conversation in the welcome project, with project history](../../images/app/en/session-main.webp)

The real desktop app is displaying a preloaded example conversation: projects and history on the left, the conversation in the middle. The example illustrates the interface, not a live model run. During an actual task, file changes can be reviewed line by line in the conversation and workspace.

## How this relates to external CLI runtimes

EchoFlow AgentMates ships its own `agentmates` CLI runtime, with the desktop app providing the graphical workspace around it. Model providers, execution runtimes, and compatibility settings stay separate; old CLI names and data paths are used only for migration and compatibility.

Two practical consequences:

- **You don't install an external CLI first.** The CLI runtime ships inside the installer. No Node.js, no npm, no global commands.
- **Nothing is missing.** Permission prompts, subagents, Skills, MCP, memory — it's the same machinery, just shown as an interface instead of scrolling terminal output.

If you'd rather stay in the terminal, the CLI is still there: see [Command line](../cli/index.md).

## What it does for you

**Writes code.** Describe a goal — add a feature, fix a bug, restyle a page — and it finds the files, reads the surrounding context, makes the edits, and tells you which files it touched.

**Shows its work.** Every edit comes with an inline diff, and the workspace panel on the right collects everything changed this turn into a list you can open file by file. Don't like it? Send it back.

**Delegates.** Big tasks can be split across subagents running in parallel, with their progress visible in the activity panel. You can also give each agent its own model, tools, and system prompt.

**Runs on a schedule.** Tidy up logs every morning, audit dependencies every week — set a job on a schedule and it clocks in on its own, leaving a record of each run.

**Follows you to your phone.** Install the EchoFlow AgentMates app on Android or iPhone and pair it by scanning the QR code under **Phone connection** in the desktop app. Away from your computer, you can approve commands, answer questions, and start new tasks; without the app, scan the code with your phone's browser instead. Or connect Telegram, Feishu, or WeChat and drive it from a chat window. See [Mobile app and remote connection](../desktop/remote.md).

## Three commitments

**Local first.** Sessions, settings, memory, and skills are primarily stored on your computer; the exact directories depend on how the application is run and configured. Account sign-in, model calls, MCP, messaging, remote connections, and updates may use the network and send the data those features require. Local first does not mean fully offline. See [Privacy and network access](./privacy.md).

**Your choice of model.** Nothing is locked to one vendor. Sign in with a Claude, ChatGPT, or Grok account; use a built-in preset for DeepSeek, Kimi, or Zhipu GLM; or point it at a local model running in LM Studio or Ollama and pay nothing at all.

**You approve the changes.** The default is "Ask permissions" — it stops and asks before writing a file or running a risky command. Loosen it to auto-accept edits, or tighten it so it can only plan and never touch a file. Five levels, switchable any time.

## Start here

Work through these in order; about twenty minutes gets you to a working first session.

:::steps
1. **[Download and install](./install.md)**

   Installers for all three platforms, and what to do when the OS blocks them.

2. **[Choose and connect a model](./models.md)**

   Five access methods: the recommended EchoFlow SiHub service, official Claude/ChatGPT/Grok/DeepSeek sign-in, third-party API keys, local models via LM Studio or Ollama, and the Magpie gateway. Pick the one that matches what you already have; the full SiHub sign-in flow is in [Sign in to EchoFlow SiHub](./account.md).

3. **[Run your first session](./first-session.md)**

   Pick a folder, set permissions, state a goal, watch it work, review the diff.

4. **Review the changes, then pick a guide**

   Review diffs file by file and leave line comments in the [workspace](../desktop/workspace.md); to practice toward a concrete goal, pick a path from the [practical guides](../cases/index.md).
:::

Once it's running, the [desktop feature map](../desktop/index.md) shows what else is in the box.

Stuck along the way? [Won't install, won't open, won't connect](./troubleshooting.md) is organized by symptom.
