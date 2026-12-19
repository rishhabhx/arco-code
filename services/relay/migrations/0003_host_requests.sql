create table "hostRequest" ("id" text not null primary key, "email" text not null, "hostId" text not null, "hostKey" text not null, "room" text not null, "label" text not null, "code" text not null, "status" text not null, "userId" text references "user" ("id") on delete cascade, "address" text, "createdAt" date not null, "expiresAt" date not null, "decidedAt" date);

create index "hostRequest_email_idx" on "hostRequest" ("email");

create index "hostRequest_room_idx" on "hostRequest" ("room");

create index "hostRequest_expiresAt_idx" on "hostRequest" ("expiresAt");
