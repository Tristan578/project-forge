/** Read an answer, and say with each piece of it that it goes on. */
export async function readJson(response: Response, goOn: () => void): Promise<unknown> {
  if (!response.body) return response.json();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    goOn();
    text += decoder.decode(value, { stream: true });
  }
}
