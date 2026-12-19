alter table "user" add column "hostLimit" integer;

create table "host" ("id" text not null primary key, "userId" text not null references "user" ("id") on delete cascade, "hostId" text not null, "hostKey" text not null, "room" text not null, "label" text not null, "createdAt" date not null, "updatedAt" date not null);

create index "host_userId_idx" on "host" ("userId");

create index "host_room_idx" on "host" ("room");
