---
name: functional-go
description: >
  Use with `go` when writing or changing Go domain types, state or errors, above all
  status plus per-state fields, shared slices/maps, `return nil, nil` or
  string-matched errors.
license: MIT
metadata:
  author: Matanel Gordon
  source: https://github.com/MatanelGordon/skills
---

# Functional Go

Go isn't functional: no `Result[T]`, no `samber/lo`/`mo`, no monads; `(T, error)`
already is errors-as-values and a `for` loop reads fine. Idioms, layout and version
floors: the `go` skill. Local mutation is fine; the codebase's conventions come first.

1. **Values, not shared state.** Return a changed copy; clone slices and maps that cross a boundary.
2. **States are sealed interfaces,** switched exhaustively, checked by a linter.
3. **Expected failures are typed errors,** matched with `errors.Is`/`errors.AsType`, never by string.
4. **Parse at the boundary.** Raw input becomes a valid type once; nobody re-checks it.
5. **Pure core, imperative shell.** Logic takes `now`; I/O lives in handlers and `main`.

## Values

```go
type Cart struct{ items []Item }

func (c Cart) With(it Item) Cart { // value receiver: the caller's Cart is untouched
	c.items = append(slices.Clone(c.items), it) // without Clone, append can write into the caller's array
	return c
}

func (c Cart) Items() []Item { return slices.Clone(c.items) } // never hand out the backing array
```

Copying a struct copies a slice's header, not its data. Pointer receivers stay
right for identity or a lock: servers, connections, anything with a `sync.Mutex`.

## Sealed interfaces, not status fields

```go
// ✗ type Job struct{ Status, Worker, Output string } // which fields are set? nothing says

//sumtype:decl
type JobState interface{ isJobState() }
type Pending struct{}
type Running struct {
	Worker    WorkerID
	StartedAt time.Time
}
type Done struct{ Output string }

func (Pending) isJobState() {}
func (Running) isJobState() {}
func (Done) isJobState()    {}

func Describe(s JobState) string {
	switch s := s.(type) {
	case Pending:
		return "queued"
	case Running:
		return "running on " + string(s.Worker)
	case Done:
		return "done: " + s.Output
	}
	panic(fmt.Sprintf("unhandled JobState %T", s)) // unreachable while the linter passes
}
```

The unexported method seals the set; `//sumtype:decl` makes `gochecksumtype` fail
the build on a missed state, so write no `default:`. No data per state? `iota` + `exhaustive`.

## Typed errors

```go
var ErrNotFound = errors.New("not found")

type InvalidError struct{ Field, Reason string }

func (e *InvalidError) Error() string { return e.Field + ": " + e.Reason }

func StatusFor(err error) int {
	if errors.Is(err, ErrNotFound) {
		return http.StatusNotFound
	}
	if _, ok := errors.AsType[*InvalidError](err); ok { // Go 1.26+; below, errors.As
		return http.StatusUnprocessableEntity
	}
	return http.StatusInternalServerError
}
```

A sentinel when callers need *which* failure, a type when they need its data;
wrap with `%w` and context. No `return nil, nil`: return `ErrNotFound`, or
`(T, bool)` where absence is normal. `panic` is for programmer error only.

## Parse at the boundary

```go
type Email struct{ addr string } // unexported field: ParseEmail is the only way in

func ParseEmail(raw string) (Email, error) {
	a, err := mail.ParseAddress(raw)
	if err != nil {
		return Email{}, &InvalidError{Field: "email", Reason: "not an address"}
	}
	return Email{addr: a.Address}, nil
}

type Signup struct {
	Email Email
	Name  string
}

func ParseSignup(r io.Reader) (Signup, error) {
	var dto struct{ Email, Name string } // the wire shape; never leaves this function
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&dto); err != nil {
		return Signup{}, &InvalidError{Field: "body", Reason: err.Error()}
	}
	email, err := ParseEmail(dto.Email)
	if dto.Name == "" {
		err = errors.Join(err, &InvalidError{Field: "name", Reason: "required"}) // report all, not the first
	}
	if err != nil {
		return Signup{}, err
	}
	return Signup{Email: email, Name: dto.Name}, nil
}
```

`type UserID string` is for identity (anyone can write `UserID("")`); a value that
must be valid gets the unexported-field struct. `Email{}` is no email at all.

## Pure core, imperative shell

```go
//sumtype:decl
type Command interface{ isCommand() }
type Start struct{ Worker WorkerID }
type Finish struct{ Result string }

func (Start) isCommand()  {}
func (Finish) isCommand() {}

var ErrIllegalTransition = errors.New("illegal transition")

func Decide(s JobState, cmd Command, now time.Time) (JobState, error) { // every rule; no clock, no I/O
	switch c := cmd.(type) {
	case Start:
		if _, ok := s.(Pending); ok {
			return Running{Worker: c.Worker, StartedAt: now}, nil
		}
	case Finish:
		if _, ok := s.(Running); ok {
			return Done{Output: c.Result}, nil
		}
	}
	return s, fmt.Errorf("%T while %T: %w", cmd, s, ErrIllegalTransition)
}

func (j Jobs) Start(ctx context.Context, id JobID, w WorkerID) error { // shell: read, decide, write
	s, err := j.store.Load(ctx, id) // store: an interface declared here, where it's used
	if err != nil {
		return fmt.Errorf("loading job %s: %w", id, err)
	}
	next, err := Decide(s, Start{Worker: w}, time.Now())
	if err != nil {
		return err
	}
	return j.store.Save(ctx, id, next)
}
```

Test `Decide` with a table and a fixed `now`, no mocks. Parameters: `ctx` first
(Go's rule), then data, callbacks last; dependencies live on the shell's
receiver; four or more data parameters become one struct.

## Enforce it: `.golangci.yml` (golangci-lint v2)

```yaml
version: "2"
linters:
  enable: [gochecksumtype, exhaustive, nilnil, errorlint, errname, forcetypeassert]
  settings:
    gochecksumtype: { default-signifies-exhaustive: false } # default: must not hide a missing state
    exhaustive: { default-signifies-exhaustive: false }
```

| Reach for | Instead |
|---|---|
| `Status` field + fields valid per status | sealed interface, one struct per state |
| storing or returning a caller's slice/map | `slices.Clone` / `maps.Clone` |
| `err.Error() == "..."` | sentinel + `errors.Is`, type + `errors.AsType` |
| `return nil, nil` | `ErrNotFound`, or `(T, bool)` |
| `time.Now()` inside logic | a `now time.Time` parameter |
