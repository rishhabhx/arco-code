create table "pushDevice" ("id" text not null primary key, "userId" text not null references "user" ("id") on delete cascade, "platform" text not null, "token" text not null, "sandbox" integer, "p256dh" text not null, "auth" text not null, "label" text not null, "appVersion" text, "notify" text not null, "createdAt" date not null, "updatedAt" date not null, "lastSentAt" date, "lastError" text);

create index "pushDevice_userId_idx" on "pushDevice" ("userId");

create index "pushDevice_token_idx" on "pushDevice" ("token");
