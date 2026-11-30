// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Vite, which runs the unit tests, imports a file's text when its path ends in ?raw.
declare module '*.md?raw' {
  const text: string;
  export default text;
}
