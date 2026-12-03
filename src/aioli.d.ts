declare module '@biowasm/aioli' {
  interface SamtoolsWorker {
    mount(files: File[]): Promise<string[]>;
    exec(command: string, args: string[]): Promise<{stdout: string; stderr: string}>;
    downloadBlob(path: string): Promise<Blob | false>;
    fs: {unlink(path: string): Promise<void>};
  }
  const Aioli: new (tools: string[], options: {printInterleaved: false}) => Promise<SamtoolsWorker>;
  export default Aioli;
}
