// An Electron launcher can detach when its log readers close. A broken
// stdout or stderr pipe should not bring down the desktop main process.
export function guardLogPipe(stream) {
  stream.on('error', error => {
    if (error.code !== 'EPIPE') throw error;
  });
}

guardLogPipe(process.stdout);
guardLogPipe(process.stderr);
