# 0201. The design system of Nocthly

## Context

The first design of Koda put every part of a page in a card with a border, each
with a title, a sentence and its settings. It was correct and heavy: a person had
to read a page to find what to press, and the first use asked for decisions that
Koda can take. [Nocthly](https://github.com/ryan-mf-eloy/nocthly) is an app
under the MIT licence, with the look and the ease that the owner of Koda
wants here. It is a page for one thing at a time; Koda is a window for many.

## Decision

Koda follows the design of Nocthly. Its rules are the principles of
[the design system](../design-system.md); this is what was taken and what was not.

| From Nocthly                                           | In Koda                                                                                 |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| One black page, content without boxes                  | The same, inside a frame (its violet light left with ADR 0211); light has a white page  |
| Geist, large regular titles, opacity instead of weight | The same, with the size of text that the person chooses                                 |
| Capsules, a line for text, one white button            | The same, on the four heights that Koda already had                                     |
| Springs, each for one kind of movement                 | The same values, for `motion/react` and as curves for CSS                               |
| A pill of destinations at the bottom                   | The five places of the workspace; conversations, agents and projects keep their sidebar |
| A mark that glides between the words of a page         | `PageNav`, for the settings and for an agent                                            |
| First use as one question per screen                   | Team, model, done; what the computer already has is found and connected by itself       |
| The effort slider with a drawing at the last level     | Was there before this decision (R5785)                                                  |

Tokens, primitives and motion keep their names, so a feature changed in its own
file. Two things differ for a reason. Nocthly is dark only: in light, words in a
state colour need a dark ink to be read, and the same ink in a dot looks brown, so
dots, bars and rings have colours of their own (`…-mark`). Nocthly has few lists:
the code, the tasks and the reports of Koda keep dense rows.

Settings that had a good default left the page. They are in a `Fold` named
"Advanced", in the `Ellipsis` menu, or gone when Koda can decide. None of them left
the contract: a value that was set before stays as it was.

## Consequences

Space does what lines did, so a page is longer and its order matters more: first
what needs the person, then what is used daily, last what is set once. A new part
of a page starts without a box, and a review asks for the reason of each fill.
A test that looked for a field that is now folded opens the fold first.

The font is a dependency, `@fontsource-variable/geist` with its mono, in place of
Inter and JetBrains Mono. It is under the SIL Open Font License, like those.

## Alternatives considered

A theme on top of the old components would have changed the colours and kept the
boxes, which were the problem. A package shared by both apps would tie their
releases together for about twenty small components.
