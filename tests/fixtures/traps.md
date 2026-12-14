Setext Heading One
==================

Setext heading two
------------------

* star bullet one
* star bullet two
    * nested four-space star

+ plus bullet

Paragraph with trailing whitespace   
hard break above and *underscore-free* emphasis and __strong underscores__ and _em underscores_.

Escaped chars: \*not emphasis\*, \# not heading, 1\. not a list, \[not a link\], back\\slash.

A [reference link][ref] and a [collapsed][] and a [shortcut] reference.

[ref]: https://example.com/ref "Ref Title"
[collapsed]: https://example.com/collapsed
[shortcut]: <https://example.com/short cut>

<div class="raw">
  <b>raw html</b> block
</div>

Inline <kbd>Ctrl</kbd> html and an autolink <https://example.com> and www.example.com.

```go
func main() {
	if x {
		fmt.Println("tabs")
	}
}
```

~~~
tilde fence
~~~

    indented code block

| Command | Notes |
| :--- | ---: |
| `a \| b` | pipe in code |
| `<workspace>` | angle brackets |
|unpadded|cell|

1. First ordered
   - nested bullet
   - [ ] nested task
   - [x] done task

   ```bash
   echo "code under ordered item"
   ```
2. Second ordered
   1. nested ordered
3) paren delimited

- [ ] top task
- [x] top done

***

___

Final paragraph with a footnote-like [^1] marker and ~~strike~~.
