/** Auth.js error codes in plain words, each with something to do next. */
export function signInProblem(code: string): string {
  switch (code) {
    case "OAuthAccountNotLinked":
    case "AccountNotLinked":
      return "That email already has a Vybd account that signs in another way. Use the option you used the first time.";
    case "Verification":
      return "That sign-in link has expired or was already used. Ask for a new one below.";
    case "OAuthCallbackError":
      return "Sign-in was cancelled. Try again and choose Allow.";
    case "Configuration":
      return "Something went wrong on our side. Try again in a private window; if it still fails, tell whoever invited you.";
    default:
      return "Sign-in didn’t work. Try again, or use a different option.";
  }
}
