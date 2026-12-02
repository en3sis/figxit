// The tests run shells in pseudo-terminals and read them as xterm. Without this, the shells would take the terminal
// type of whatever runs the tests, and CI sets none, so zsh would treat its terminal as dumb.
process.env.TERM = "xterm-256color";
