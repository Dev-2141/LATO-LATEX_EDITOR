# How LATO works

Pictures of each moving part. The diagrams are Mermaid, so GitHub draws them
straight from this file.

<p align="center"><img src="images/architecture.svg" alt="LATO architecture" width="100%"></p>

## 1. Who may do what: three locks on every request

Nothing trusts the browser. The web app checks the request, then Postgres
checks it again with Row Level Security, using the person's own session. The
web app never holds a key that skips those rules.

```mermaid
flowchart LR
    R([Request]) --> C{HTTPS via Caddy}
    C --> P["proxy.ts<br/>fresh CSP nonce,<br/>session refresh"]
    P --> A{"Signed in?<br/>2-step done<br/>if turned on?"}
    A -- no --> S[/Sign-in page/]
    A -- yes --> X{"Same origin?<br/>Under rate limit?"}
    X -- no --> D[/Refused/]
    X -- yes --> DB[("Postgres<br/>Row Level Security<br/>+ restrictive 2-step policy<br/>+ not suspended")]
    DB -- row allowed --> OK[/Data/]
    DB -- row not yours --> N[/Nothing returned/]

    classDef lock fill:#1B2E3C,color:#F3E3E2,stroke:#0C0C1E
    classDef stop fill:#4B0000,color:#F3E3E2,stroke:#0C0C1E
    class C,A,X,DB lock
    class D,N,S stop
```

## 2. Signing in

```mermaid
flowchart TD
    E[Email + password] --> L{"Too many tries<br/>from this IP or email?"}
    L -- yes --> W[/Wait and try later/]
    L -- no --> V{Password right?}
    V -- no --> W2[/"Same message either way<br/>(no hint which part was wrong)"/]
    V -- yes --> M{2-step turned on?}
    M -- no --> H[Projects page]
    M -- yes --> T[Enter 6-digit code] --> T2{Code right?}
    T2 -- yes --> H2["Projects page<br/>session raised to aal2"]
    T2 -- no --> T
    H2 --> CR{"Admin role<br/>in the database?"}
    CR -- yes --> CTRL[Control room link appears]
```

## 3. Building a PDF with Forge

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant W as Web app
    participant DB as Supabase (RLS)
    participant F as Forge sandbox
    You->>W: press Forge
    W->>W: same-origin, rate limit, hourly quota
    W->>DB: read project files as you
    DB-->>W: only files you may see
    W->>F: signed job (HMAC, under 60 s old)
    F->>F: fresh folder, no network, no shell escape
    F->>F: prlimit: 300 MB files, 1.5 GB memory, CPU time
    F-->>W: PDF + SyncTeX + log
    W->>DB: record build (for the Control room)
    W-->>You: PDF, plain-language errors, Jump-link data
```

## 4. Saving, history and Time Rewind

```mermaid
flowchart LR
    K[You type] --> AS["Autosave<br/>(version-checked)"]
    AS --> Q{"Someone saved<br/>a newer version?"}
    Q -- yes --> CF[/"Conflict shown,<br/>nothing overwritten"/]
    Q -- no --> F[(files)]
    F --> HT{"Last history entry<br/>under 5 minutes old<br/>and by you?"}
    HT -- yes --> UPD[Update that entry]
    HT -- no --> NEW[New history entry]
    UPD & NEW --> TR[Time Rewind:<br/>compare any two, restore]
    TR --> RS[Restore is itself<br/>a history entry]
```

## 5. Sharing and live co-editing

```mermaid
flowchart TD
    O[Owner] -->|invite by email,<br/>pick a role| R{Role}
    R --> ED[Editor:<br/>edits, builds]
    R --> RV[Reviewer:<br/>suggests, comments]
    R --> VW[Viewer:<br/>reads, builds]
    ED & RV & VW --> TK["Web app gives a<br/>90-second ticket"]
    TK --> PW["Pair-write service<br/>checks ticket + role"]
    PW --> Y[Live cursors and text<br/>merged with Yjs]
    Y --> SV["Saved every ~1.5 s<br/>through a checked database call"]
    RV --> SG[Suggestions] --> AC{Owner or editor<br/>accepts?}
    AC -- yes --> ED2[Change goes into the text]
    AC -- no --> DROP[Suggestion closed]
```

## 6. Git push and pull

```mermaid
flowchart TD
    subgraph Push
      P1[Push] --> P2{"Branch moved since<br/>last sync?"}
      P2 -- yes --> P3[/Refused: pull first/]
      P2 -- no --> P4["One commit with every<br/>project file on top of the branch"]
      P4 --> P5["Files LATO doesn't hold<br/>(.gitignore, scripts) left alone"]
    end
    subgraph Pull
      L1[Pull] --> L2[Fetch branch]
      L2 --> L3{"For each file:<br/>who changed it?"}
      L3 -- only Git --> L4[Take Git's copy]
      L3 -- only LATO --> L5[Keep yours]
      L3 -- both, different lines --> L6[Merge line by line]
      L3 -- both, same lines --> L7["Keep yours, save Git's<br/>beside it as name.from-git.tex"]
      L3 -- deleted in Git --> L8[Move to the bin]
    end
```

Access tokens are encrypted with AES-256-GCM before they reach the database,
and only hosts on the allow-list are contacted.

## 7. Backups (Vault)

```mermaid
flowchart LR
    N((Every night)) --> DUMP[Dump the whole database]
    DUMP --> MAN[Manifest:<br/>row count + fingerprint<br/>per table]
    DUMP --> ENC[Encrypt with age]
    ENC --> STORE[(Backup folder<br/>synced off the machine)]
    STORE --> DRILL[Restore into a<br/>throwaway database]
    DRILL --> CMP{Matches the<br/>manifest?}
    CMP -- yes --> PASS[/DRILL PASS logged/]
    CMP -- no --> FAIL[/DRILL FAIL logged/]
```

## 8. Installing

```mermaid
flowchart TD
    A["./lato setup<br/>(Windows: .\lato.ps1 setup)"] --> B["Asks for your Supabase URL,<br/>anon key, web address"]
    B --> C["Makes every secret,<br/>writes .env"]
    C --> D["Writes lato-database.sql"]
    D --> E["Paste it once into the<br/>Supabase SQL editor"]
    E --> F["./lato up"]
    F --> G["Builds web, Forge, Pair-write;<br/>starts Caddy if the address is https"]
    G --> H{"./lato status<br/>all healthy?"}
    H -- yes --> I[/Open LATO in the browser/]
    H -- no --> J["./lato logs"]
```

Full steps: [INSTALL.md](../INSTALL.md).
