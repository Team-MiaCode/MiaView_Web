export async function seekVideo(video, second, signal) {
  signal.throwIfAborted();
  const time = Math.min(Math.max(0,second),Math.max(0,video.duration - .000001));
  if (!video.seeking && Math.abs(video.currentTime - time) < .000001) return;
  await new Promise((resolve,reject) => {
    const finish = error => {
      video.removeEventListener("seeked",onSeek); video.removeEventListener("error",onError); signal.removeEventListener("abort",onAbort);
      error ? reject(error) : resolve();
    };
    const onSeek = () => finish(), onError = () => finish(new Error("PV 视频帧读取失败")), onAbort = () => finish(signal.reason);
    video.addEventListener("seeked",onSeek,{once:true}); video.addEventListener("error",onError,{once:true}); signal.addEventListener("abort",onAbort,{once:true});
    video.currentTime = time;
  });
}
