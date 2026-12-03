// auth.js
// Accounts with Better Auth, stored in the same Postgres database.
//  - Everyone starts as a guest (anonymous plugin), so stats count from the first round.
//  - A guest can create a real account (email + password + username) or sign in with
//    Google; their stats move over.
//  - Forgotten passwords are reset by email (Resend).
//  - The client is on another domain, so it authenticates with a bearer token
//    (bearer plugin) instead of cookies. The same token authenticates the socket.
const crypto = require("crypto");
const { betterAuth } = require("better-auth");
const { anonymous, username, bearer, oauthPopup } = require("better-auth/plugins");
const { moveStats } = require("./db/stats");
const { sendEmail, emailEnabled, resetPasswordEmail } = require("./email");

const googleEnabled = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);

// Which sign-in features this server offers (the client shows only those).
// Reset works without Resend in development: the link is logged instead.
const authFeatures = () => ({
  google: googleEnabled(),
  passwordReset: emailEnabled() || process.env.NODE_ENV !== "production",
});

function authOptions({ pool, trustedOrigins }) {
  if (!process.env.BETTER_AUTH_SECRET && process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_SECRET must be set in production.");
  }
  return {
    database: pool,
    secret: process.env.BETTER_AUTH_SECRET,
    baseURL: process.env.BETTER_AUTH_URL,
    trustedOrigins,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        if (user.isAnonymous) return; // guests have no real email
        await sendEmail({ to: user.email, ...resetPasswordEmail({ name: user.name, url }) });
      },
    },
    // Google sign-in runs in a popup (oauthPopup plugin), which hands the session
    // token back to the client: no cookies across domains.
    socialProviders: googleEnabled()
      ? {
          google: {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            prompt: "select_account",
          },
        }
      : {},
    account: {
      // Signing in with Google to an existing email/password account links the two.
      accountLinking: { enabled: true, trustedProviders: ["google"] },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 90, // 90 days
      updateAge: 60 * 60 * 24, // refresh at most once a day
    },
    plugins: [
      anonymous({
        emailDomainName: "guest.presidents.invalid",
        generateName: () => `Guest ${crypto.randomInt(1000, 9999)}`,
        // Runs when a guest signs up or signs in: carry their rounds over before
        // the guest user is deleted.
        onLinkAccount: async ({ anonymousUser, newUser }) => {
          await moveStats(pool, anonymousUser.user.id, newUser.user.id);
        },
      }),
      username({ minUsernameLength: 3, maxUsernameLength: 20 }),
      bearer(),
      oauthPopup(),
    ],
  };
}

function createAuth(options) {
  return betterAuth(options);
}

// Resolve a bearer token to a user, or null.
async function userFromToken(auth, token) {
  if (!auth || !token || typeof token !== "string") return null;
  try {
    const session = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    return session ? publicUser(session.user) : null;
  } catch {
    return null;
  }
}

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    username: u.displayUsername || u.username || null,
    isGuest: !!u.isAnonymous,
  };
}

// The guest behind a token, or null. Used to move a guest's rounds after a sign-in
// that didn't go through the guest's own session (Google, in a popup).
async function guestFromToken(auth, token) {
  if (!auth || !token || typeof token !== "string") return null;
  try {
    const session = await auth.api.getSession({
      headers: new Headers({ authorization: `Bearer ${token}` }),
    });
    return session?.user?.isAnonymous ? session.user : null;
  } catch {
    return null;
  }
}

async function deleteUser(auth, userId) {
  const ctx = await auth.$context;
  await ctx.internalAdapter.deleteUser(userId);
}

module.exports = { authOptions, authFeatures, createAuth, userFromToken, guestFromToken, deleteUser, publicUser };
