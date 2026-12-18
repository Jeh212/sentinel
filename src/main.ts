#!/usr/bin/env bun
import { main } from "./cli/cli.ts";

await main(process.argv.slice(2));
